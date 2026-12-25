// Dry-run by default. Only the English native template column is in scope.
// --apply requires a private backup path; never print text or credentials.
import mysql from 'mysql2/promise';
import {writeFileSync} from 'node:fs';
import {repairChatPunctuation} from '../src/chat-encoding.ts';
const apply=process.argv.includes('--apply');
const backup=process.env.PLAYERBOT_TEXT_BACKUP;
if(apply&&(!backup||!backup.startsWith('/')))throw Error('absolute private PLAYERBOT_TEXT_BACKUP required');
const db=await mysql.createConnection({host:process.env.MYSQL_HOST,user:process.env.MYSQL_USER||'root',password:process.env.MYSQL_PASSWORD,charset:'utf8mb4'});
try {
 const [schemas]=await db.query<mysql.RowDataPacket[]>("SELECT table_schema FROM information_schema.tables WHERE table_name='ai_playerbot_texts'");
 if(schemas.length!==1)throw Error('expected one unambiguous Playerbots text table');
 const schema=String(schemas[0]?.TABLE_SCHEMA??schemas[0]?.table_schema);
 if(!/^[a-zA-Z0-9_]+$/.test(schema))throw Error('invalid schema');
 const table='`'+schema+'`.ai_playerbot_texts';
 await db.beginTransaction();
 const [rows]=await db.query<mysql.RowDataPacket[]>('SELECT id,text FROM '+table+' ORDER BY id LIMIT 10001'+(apply?' FOR UPDATE':''));
 if(rows.length>10000)throw Error('template count exceeds review bound');
 const changed=rows.filter(r=>repairChatPunctuation(String(r.text))!==r.text);
 if(apply){
  writeFileSync(backup!,JSON.stringify({schema,table:'ai_playerbot_texts',column:'text',captured_at:new Date().toISOString(),rows:changed}),{flag:'wx',mode:0o600});
  for(const row of changed)await db.execute('UPDATE '+table+' SET text=? WHERE id=?',[repairChatPunctuation(String(row.text)),row.id]);
  await db.commit();
 }else await db.rollback();
 console.log(JSON.stringify({mode:apply?'applied':'dry_run',templates_scanned:rows.length,templates_changed:changed.length,native_cache:'worldserver restart required; existing chat history is unchanged'}));
}catch(e){await db.rollback();throw e;}finally{await db.end();}
