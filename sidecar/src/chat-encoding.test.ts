import {expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {repairChatPunctuation} from './chat-encoding.ts';
test('repairs the exact live loot template without breaking links',()=>{
 const source="Got myself a |cff1eff00|Hitem:774:0:0:0|h[Malachite]|h|r, now we\u00e2\u20ac\u2122re talking.";
 const repaired=repairChatPunctuation(source);
 expect(repaired).toBe(source.replace('\u00e2\u20ac\u2122',"'"));
 expect(repairChatPunctuation(repaired)).toBe(repaired);
});
test('preserves valid Unicode, placeholders and unrelated text',()=>{
 for(const text of ['Français 中文 José','we’re talking','%item_link %target','|cffff0000hi|r'])expect(repairChatPunctuation(text)).toBe(text);
 expect(repairChatPunctuation('we\u00e2\u0080\u0099re')).toBe("we're");
});
test('all command-line SQL import paths declare UTF-8',()=>{
 for(const path of ['initialize-playerbots-db.sh','apply-ai-mmo-migrations.sh']){
  const script=readFileSync(new URL('../../scripts/'+path,import.meta.url),'utf8');
  for(const line of script.split('\n').filter(l=>/^\s*mysql\s/.test(l)))expect(line).toContain('--default-character-set=utf8mb4');
 }
});
