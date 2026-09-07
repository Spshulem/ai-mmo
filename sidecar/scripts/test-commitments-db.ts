// Isolated integration test. Fixture authority is not a production verifier.
import mysql from "mysql2/promise";
import {randomUUID} from "node:crypto";
import assert from "node:assert/strict";
import {CommitmentStore, type CommitmentAuthority} from "../src/living-world/commitments.ts";
const name=process.env.LIVING_WORLD_TEST_DB??"";
if(!/^ai_mmo_commitment_test_[a-z0-9_]{8,40}$/.test(name))throw Error("explicit isolated LIVING_WORLD_TEST_DB required");
const opts={host:process.env.MYSQL_HOST,port:Number(process.env.MYSQL_PORT??3306),user:process.env.MYSQL_USER,password:process.env.MYSQL_PASSWORD};
const admin=await mysql.createConnection(opts);let created=false;
try{
  await admin.query(`CREATE DATABASE \`${name}\``);created=true;
  const db=mysql.createPool({...opts,database:name,connectionLimit:16,multipleStatements:true});
  try{
    const sql=await Bun.file(new URL("../../sql/ai_mmo/027_living_world_commitments.sql",import.meta.url)).text();
    assert.deepEqual(sql.match(/\bUSE\s+[^;]+;/gi),["USE ai_mmo;"]);
    await db.query(sql.replace("USE ai_mmo;",""));await db.query(sql.replace("USE ai_mmo;",""));
    let now=1000;
    const evidence=new Set<string>();
    const authority:CommitmentAuthority=async(_,p,op)=>{assert(evidence.has(op?.evidence_id??p.source_event_id),"unverified fixture evidence");};
    const store=new CommitmentStore(db,authority,()=>now);
    const proposal=(members:number[])=>{const source_event_id=randomUUID();evidence.add(source_event_id);return {commitment_id:randomUUID(),source_event_id,participants:members,terms:{kind:"quest",quest_id:12},deadline_ms:100000};};
    const a=proposal([7,8]),b=proposal([7,9]);
    await Promise.all(Array.from({length:100},()=>store.propose(a)));
    await store.propose(b);
    await assert.rejects(()=>store.propose({...a,terms:{kind:"quest",quest_id:13}}));
    const operation=(commitment_id:string,actor_soul_id:number,expected_version:number,action:string)=>{
      const evidence_id=randomUUID();evidence.add(evidence_id);
      return {operation_id:randomUUID(),commitment_id,actor_soul_id,expected_version,action,evidence_id};
    };
    const accept=operation(a.commitment_id,7,0,"accept");
    const results=await Promise.all(Array.from({length:100},()=>store.transition(accept)));
    assert.equal(results.filter(r=>!r.duplicate).length,1);
    await assert.rejects(()=>store.transition(operation(b.commitment_id,7,0,"accept")),"double booking");
    await assert.rejects(()=>store.transition(operation(a.commitment_id,8,0,"accept")),"stale version");
    await assert.rejects(()=>store.transition({...operation(a.commitment_id,8,1,"accept"),evidence_id:randomUUID()}));
    assert.equal((await store.transition(operation(a.commitment_id,8,1,"accept"))).state,"accepted");
    await assert.rejects(()=>store.transition(operation(a.commitment_id,7,2,"fulfill")));
    assert.equal((await store.transition(operation(a.commitment_id,7,2,"start"))).state,"executing");
    await assert.rejects(()=>store.transition(operation(a.commitment_id,7,3,"cancel")));
    await store.transition(operation(a.commitment_id,7,3,"uncertain"));
    now=200000;
    await assert.rejects(()=>store.transition(operation(a.commitment_id,7,4,"expire")));
    const restarted=new CommitmentStore(db,authority,()=>now);
    assert.equal((await restarted.transition(accept)).duplicate,true,"restart retry");
    assert.equal((await restarted.transition(operation(a.commitment_id,7,4,"fulfill"))).state,"fulfilled");
    const [held]=await db.query<mysql.RowDataPacket[]>("SELECT COUNT(*) n FROM soul_commitment_participant WHERE reserved_soul_id IS NOT NULL");
    assert.equal(Number(held[0]!.n),0,"terminal outcome releases reservations");
    assert.equal((await restarted.transition(operation(b.commitment_id,9,0,"expire"))).state,"expired");
    now=1000;
    const c=proposal([20,21]),d=proposal([20,22]);
    await store.propose(c);await store.propose(d);
    const race=await Promise.allSettled([store.transition(operation(c.commitment_id,20,0,"accept")),store.transition(operation(d.commitment_id,20,0,"accept"))]);
    assert.equal(race.filter(r=>r.status==="fulfilled").length,1,"concurrent competing plans reserve once");
    const winner=race[0]!.status==="fulfilled"?c:d;
    await store.transition(operation(winner.commitment_id,20,1,"cancel"));
    const [journal]=await db.query<mysql.RowDataPacket[]>("SELECT COUNT(*) n FROM soul_commitment_event WHERE commitment_id=?",[winner.commitment_id]);
    assert.equal(Number(journal[0]!.n),2,"accept and cancel journal are durable");
    console.log("PASS: 100 duplicate proposals/acceptances, competing booking, native-evidence rejection, stale version, uncertainty, restart and reservation release");
  }finally{await db.end();}
}finally{if(created)await admin.query(`DROP DATABASE \`${name}\``);await admin.end();}
