// Run only on the test host. Creates and drops one uniquely named fixture DB.
// Does not read/write live character, soul or memory tables.
import mysql from 'mysql2/promise';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createDuelRoute} from '../src/soul-runtime/duel.ts';
import assert from 'node:assert/strict';
const name=process.env.SOUL_TEST_MYSQL_DATABASE;
if(!name||!/^ai_mmo_duel_test_[0-9]+$/.test(name))throw Error('unique SOUL_TEST_MYSQL_DATABASE required');
const options={host:process.env.MYSQL_HOST,port:Number(process.env.MYSQL_PORT??3306),user:process.env.MYSQL_USER,password:process.env.MYSQL_PASSWORD};
const admin=await mysql.createConnection(options);
let created=false;
let db:ReturnType<typeof mysql.createPool>|undefined;
try {
 await admin.query(`CREATE DATABASE \`${name}\``);created=true;
 db=mysql.createPool({...options,database:name,connectionLimit:16,multipleStatements:true});
 await db.query('CREATE TABLE soul_playerbot(character_guid INT PRIMARY KEY,soul_id BIGINT NOT NULL); INSERT INTO soul_playerbot VALUES(70,7); CREATE TABLE memory(id INT AUTO_INCREMENT PRIMARY KEY,player_guid INT,soul_id BIGINT,speaker VARCHAR(16),content TEXT);');
 const migration=readFileSync(new URL('../../sql/ai_mmo/026_soul_duel_commitments.sql',import.meta.url),'utf8').replace('USE ai_mmo;','');
 await db.query(migration);
 const route=createDuelRoute(()=>db!,()=>true);
 const post=async(path:string,body:unknown)=>route.request(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
 const result=async(response:Response)=>await response.json() as {dispatch?:boolean};
 const body={intent_id:randomUUID(),character_guid:70,player_guid:80};
 const results=await Promise.all(Array.from({length:100},()=>post('/claim',body).then(result)));
 assert.equal(results.filter(r=>r.dispatch).length,1,'100 duplicate claims permit exactly one dispatch');
 const competitors=await Promise.all(Array.from({length:20},()=>post('/claim',{...body,intent_id:randomUUID()} ).then(result)));
 assert.equal(competitors.filter(r=>r.dispatch).length,0,'active soul cannot accept competing intents');
 for(const state of ['requested','started','completed']){
  const response=await post('/receipt',{...body,state});assert.equal(response.status,200);
 }
 await Promise.all(Array.from({length:100},()=>post('/receipt',{...body,state:'completed'})));
 const [rows]=await db.query<mysql.RowDataPacket[]>('SELECT COUNT(*) n FROM memory');assert.equal(rows[0]?.n,1);
 const restarted=createDuelRoute(()=>db!,()=>true);
 const after=await restarted.request('/claim',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
 assert.equal((await result(after)).dispatch,false,'fresh route cannot replay prior dispatch');
 console.log('Isolated MySQL duel concurrency, receipt and restart tests: PASS');
}finally {
 if(db)await db.end();
 if(created)await admin.query(`DROP DATABASE \`${name}\``);
 await admin.end();
}
