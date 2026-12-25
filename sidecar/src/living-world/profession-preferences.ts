import {z} from "zod";
import type {Pool,RowDataPacket} from "mysql2/promise";
import {NativeSessionStore} from "./native-sessions.ts";
import {payloadHash,WorkConflict} from "./actions.ts";
import {planProfessionJob,ProfessionSnapshotSchema,ProfessionDemandSchema} from "./profession-jobs.ts";
import {ItemDemandStore} from './item-demand.ts';
import { coreSchemas } from "../core-dialect.ts";
import {resolveCoreDialect} from "../core-dialect.ts";
const professions=new Set(resolveCoreDialect().professionSkillIds);
const skills=z.array(z.number().int().refine(n=>professions.has(n))).max(2)
  .refine(v=>new Set(v).size===v.length);
export const ProfessionPreferenceSchema=z.object({event_id:z.string().uuid(),boot_id:z.string().uuid(),
  soul_id:z.number().int().positive().safe(),character_guid:z.number().int().positive().max(0xffffffff),
  generation:z.number().int().nonnegative().safe(),expected_version:z.number().int().nonnegative().safe(),
  observed_ms:z.number().int().positive().safe(),preferred_skills:skills}).strict();
export const NativeProfessionPlanSchema=ProfessionPreferenceSchema.pick({boot_id:true,soul_id:true,
  character_guid:true,generation:true,expected_version:true}).extend({
    snapshot:ProfessionSnapshotSchema,demand:ProfessionDemandSchema,
  }).strict();
export const CurrentProfessionPlanSchema=NativeProfessionPlanSchema.omit({demand:true});

export class ProfessionPreferenceStore {
  constructor(private db:Pool,private cohort:ReadonlySet<number>,private now=Date.now){}
  async update(raw:unknown){
    const q=ProfessionPreferenceSchema.parse(raw),hash=payloadHash(q);
    if(!this.cohort.has(q.soul_id))throw new WorkConflict("actor not enrolled");
    const c=await this.db.getConnection();
    try{
      await c.beginTransaction();
      const registry=new NativeSessionStore(this.db,this.cohort,this.now);
      const boot=await registry.currentBoot(c);
      // Same lock order as native registration: boot, stable mapping, actor.
      const [mapping]=await c.execute<RowDataPacket[]>("SELECT character_guid FROM soul_playerbot WHERE soul_id=? FOR UPDATE",[q.soul_id]);
      if(mapping.length!==1||Number(mapping[0]!.character_guid)!==q.character_guid)throw new WorkConflict("body mapping changed");
      const [prior]=await c.execute<RowDataPacket[]>("SELECT payload_hash,resulting_version FROM soul_profession_preference_event WHERE event_id=? FOR UPDATE",[q.event_id]);
      if(prior[0]){
        if(prior[0].payload_hash!==hash)throw new WorkConflict("preference identity reused");
        await c.commit();return {version:Number(prior[0].resulting_version),duplicate:true,command_authorized:false};
      }
      const actor=await registry.currentActor(c,q.soul_id),now=this.now();
      if(boot!==q.boot_id||!actor||actor.boot_id!==boot||actor.generation!==q.generation||actor.character_guid!==q.character_guid||
        now-q.observed_ms>30000||q.observed_ms-now>5000)throw new WorkConflict("stale profession actor");
      if(q.preferred_skills.length){
        const [known]=await c.execute<RowDataPacket[]>(`SELECT skill FROM ${coreSchemas().characters}.character_skills WHERE guid=? AND value>0 AND skill IN (${q.preferred_skills.map(()=>'?').join(',')}) FOR SHARE`,[q.character_guid,...q.preferred_skills]);
        if(!q.preferred_skills.every(skill=>known.some(row=>Number(row.skill)===skill)))throw new WorkConflict("profession not learned");
      }
      const [rows]=await c.execute<RowDataPacket[]>("SELECT version FROM soul_profession_preference WHERE soul_id=? FOR UPDATE",[q.soul_id]);
      if(Number(rows[0]?.version??0)!==q.expected_version||q.expected_version>=Number.MAX_SAFE_INTEGER)throw new WorkConflict("preference version changed");
      const version=q.expected_version+1;
      await c.execute(`INSERT INTO soul_profession_preference(soul_id,version,skills_json,updated_ms) VALUES(?,?,?,?)
        ON DUPLICATE KEY UPDATE version=VALUES(version),skills_json=VALUES(skills_json),updated_ms=VALUES(updated_ms)`,[q.soul_id,version,JSON.stringify(q.preferred_skills),now]);
      await c.execute("INSERT INTO soul_profession_preference_event(event_id,soul_id,payload_hash,resulting_version) VALUES(?,?,?,?)",[q.event_id,q.soul_id,hash,version]);
      await c.commit();return {version,duplicate:false,command_authorized:false};
    }catch(error){await c.rollback();throw error;}finally{c.release();}
  }
  async read(soulId:number){
    if(!this.cohort.has(soulId))throw new WorkConflict("actor not enrolled");
    const [rows]=await this.db.execute<RowDataPacket[]>("SELECT version,skills_json,updated_ms FROM soul_profession_preference WHERE soul_id=?",[soulId]);
    const r=rows[0];
    return {soul_id:soulId,version:r?Number(r.version):0,
      preferred_skills:r?skills.parse(typeof r.skills_json==='string'?JSON.parse(r.skills_json):r.skills_json):[],
      updated_ms:r?Number(r.updated_ms):null,command_authorized:false};
  }
  async plan(soulId:number,snapshot:unknown,demand:unknown){
    const preference=await this.read(soulId);
    if(!preference.version||!preference.preferred_skills.length)return {
      available:false as const,reason:preference.version?'profession_work_declined':'preference_not_initialized',
      preference_version:preference.version,command_authorized:false as const,
    };
    return {...planProfessionJob(snapshot,demand,preference.preferred_skills,this.now()),
      preference_version:preference.version};
  }
  /** Authenticated native planning only: input observations are not receipts,
   * inventory reservations or command authority. Keep identity and preferences
   * stable in one transaction while selecting the plan. */
  async planNative(raw:unknown,currentDemand=false){
    const q=currentDemand?{...CurrentProfessionPlanSchema.parse(raw),demand:[]}:
      NativeProfessionPlanSchema.parse(raw);
    if(!this.cohort.has(q.soul_id))throw new WorkConflict('actor not enrolled');
    const c=await this.db.getConnection();
    try{
      await c.beginTransaction();
      const registry=new NativeSessionStore(this.db,this.cohort,this.now);
      const boot=await registry.currentBoot(c);
      const [mapping]=await c.execute<RowDataPacket[]>('SELECT character_guid FROM soul_playerbot WHERE soul_id=? FOR SHARE',[q.soul_id]);
      const actor=await registry.currentActor(c,q.soul_id);
      if(boot!==q.boot_id||mapping.length!==1||Number(mapping[0]!.character_guid)!==q.character_guid||
        !actor||actor.boot_id!==boot||actor.generation!==q.generation||actor.character_guid!==q.character_guid)
        throw new WorkConflict('stale profession actor');
      const [rows]=await c.execute<RowDataPacket[]>('SELECT version,skills_json,updated_ms FROM soul_profession_preference WHERE soul_id=? FOR SHARE',[q.soul_id]);
      const row=rows[0],version=Number(row?.version??0);
      if(version!==q.expected_version)throw new WorkConflict('preference version changed');
      const preferred=row?skills.parse(typeof row.skills_json==='string'?JSON.parse(row.skills_json):row.skills_json):[];
      const current=currentDemand?await new ItemDemandStore(this.db,this.cohort,this.now).current(c,boot):[];
      const demand=currentDemand?current.map(({soul_id,version,...entry})=>({
        ...entry,inventory_already_credited:soul_id===q.soul_id,
      })):q.demand;
      const plan=!version||!preferred.length?{available:false as const,
        reason:version?'profession_work_declined':'preference_not_initialized',command_authorized:false as const}:
        planProfessionJob(q.snapshot,demand,preferred,this.now());
      const selected=plan.available?current.find(d=>d.demand_id===plan.demand_id):undefined;
      const supply_candidates='supply_candidates' in plan?(plan.supply_candidates??[]).map(candidate=>{
        const stored=current.find(d=>d.demand_id===candidate.demand_id);
        return {...candidate,...(currentDemand?{demand_revision:stored?{
          demand_id:stored.demand_id,version:stored.version,soul_id:stored.soul_id}:null}:{})};
      }):[];
      await c.commit();
      return {...plan,supply_candidates,soul_id:q.soul_id,boot_id:boot,generation:q.generation,preference_version:version,
        completion_certified:false as const,...(currentDemand?{demand_source:'native_store' as const,
          demand_revision:selected?{demand_id:selected.demand_id,version:selected.version,soul_id:selected.soul_id}:null}:{})};
    }catch(error){await c.rollback();throw error;}finally{c.release();}
  }
}
