import {Hono} from 'hono';
import {z} from 'zod';
import {zValidator} from '@hono/zod-validator';
import type {RowDataPacket} from 'mysql2';
import {pool} from '../db.ts';
import {ContinuousLifeStore} from './continuous-life-store.ts';
import {duelLifeEvent} from './duel-life.ts';

export type DuelState='claimed'|'requested'|'started'|'completed'|'interrupted'|'indeterminate';
const terminal=new Set<DuelState>(['completed','interrupted','indeterminate']);
export function duelTransition(state:DuelState,evidence:DuelState):DuelState {
 if(terminal.has(state)) return state;
 if(evidence==='indeterminate'||evidence==='interrupted') return evidence;
 if(state==='claimed'&&evidence==='requested') return evidence;
 if(state==='requested'&&evidence==='started') return evidence;
 if(state==='started'&&evidence==='completed') return evidence;
 return state;
}
export function duelReply(state:DuelState):string {
 return ({claimed:'one sec, trying the duel request here',requested:'duel request sent - accept when ready',started:'gl hf',completed:'gg',interrupted:'looks like that duel got cancelled',indeterminate:"couldn't confirm the duel request - try challenging me directly"})[state];
}
const identity={intent_id:z.string().uuid(),character_guid:z.number().int().positive(),player_guid:z.number().int().positive()};
const claimSchema=z.object(identity);
const receiptSchema=z.object({...identity,state:z.enum(['requested','started','completed','interrupted','indeterminate'])});
interface Commitment extends RowDataPacket {intent_id:string;soul_id:number;character_guid:number;player_guid:number;state:DuelState;expired:number}
export function createDuelRoute(getDb=pool,enabled=()=>process.env.AI_MMO_SOUL_DUEL_ENABLED==='1') {
 const route=new Hono();
 route.use('*',async(c,next)=>enabled()?next():c.json({error:'duel_runtime_disabled'},503));
 route.post('/claim',zValidator('json',claimSchema),async c=>{
  const req=c.req.valid('json'),db=getDb(),conn=await db.getConnection();
  try {
   await conn.beginTransaction();
   // Mapping row is the per-soul serialization lock, including an empty history.
   const [mapping]=await conn.execute<RowDataPacket[]>('SELECT soul_id FROM soul_playerbot WHERE character_guid=? FOR UPDATE',[req.character_guid]);
   if(!mapping[0]){await conn.rollback();return c.json({error:'unmapped_soul'},404);}
   const soulId=Number(mapping[0].soul_id);
   const [same]=await conn.execute<Commitment[]>('SELECT *, deadline<=NOW(3) expired FROM soul_duel_commitment WHERE intent_id=?',[req.intent_id]);
   if(same[0]){
    if(same[0].soul_id!==soulId||same[0].player_guid!==req.player_guid){await conn.rollback();return c.json({error:'intent_conflict'},409);}
    await conn.commit();return c.json({dispatch:false,say:duelReply(same[0].expired?'indeterminate':same[0].state)});
   }
   const [busy]=await conn.execute<Commitment[]>(`SELECT * FROM soul_duel_commitment WHERE soul_id=? AND
    ((state IN ('claimed','requested','started') AND deadline>NOW(3)) OR created_at>TIMESTAMPADD(SECOND,-60,NOW(3))) LIMIT 1`,[soulId]);
   if(busy[0]){await conn.commit();return c.json({dispatch:false,say:'still handling a duel request - give me a moment'});}
   await conn.execute(`INSERT INTO soul_duel_commitment(intent_id,soul_id,character_guid,player_guid,state,deadline)
    VALUES(?,?,?,?,'claimed',TIMESTAMPADD(MINUTE,10,NOW(3)))`,[req.intent_id,soulId,req.character_guid,req.player_guid]);
   await conn.commit();return c.json({dispatch:true,say:duelReply('claimed')});
  }catch(e){await conn.rollback();throw e;}finally{conn.release();}
 });
 route.post('/receipt',zValidator('json',receiptSchema),async c=>{
  const req=c.req.valid('json'),db=getDb(),conn=await db.getConnection();
  try {
   await conn.beginTransaction();
   const [rows]=await conn.execute<Commitment[]>('SELECT *, deadline<=NOW(3) expired FROM soul_duel_commitment WHERE intent_id=? FOR UPDATE',[req.intent_id]);
   const row=rows[0];
   if(!row||row.character_guid!==req.character_guid||row.player_guid!==req.player_guid){await conn.rollback();return c.json({error:'unknown_intent'},404);}
   const state=duelTransition(row.state,row.expired?'indeterminate':req.state);
   if(state!==row.state){
    await conn.execute('UPDATE soul_duel_commitment SET state=?,updated_at=NOW(3) WHERE intent_id=?',[state,req.intent_id]);
    // Atomic episode projection; replayed receipts cannot duplicate memories.
    if(state==='completed'||state==='interrupted') await conn.execute(
     "INSERT INTO memory (player_guid,soul_id,speaker,content) VALUES (?,?,'observed',?)",
     [row.player_guid,row.soul_id,state==='completed'?'You and this player finished a duel (native duel-end evidence).':'Your duel with this player was interrupted (native duel-end evidence).']);
    if(terminal.has(state)) await new ContinuousLifeStore(db).ingest(duelLifeEvent({
     soulId:Number(row.soul_id),intentId:row.intent_id,playerGuid:Number(row.player_guid),
     state:state as 'completed'|'interrupted'|'indeterminate',
    }),conn);
   }
   await conn.commit();return c.json({state,say:duelReply(state)});
  }catch(e){await conn.rollback();throw e;}finally{conn.release();}
 });
 return route;
}
