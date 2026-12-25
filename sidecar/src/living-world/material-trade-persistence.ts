import {z} from 'zod';
import type {RowDataPacket} from 'mysql2/promise';
import type {MaterialTradeAuthority} from './material-trade-store.ts';
import {WorkConflict} from './actions.ts';
import {resolveCoreDialect,type CoreDialectConfig} from '../core-dialect.ts';
import {persistedItemCountSql} from '../soul-runtime/auction-dialect.ts';

/** Read-only corroboration of the native commit callback, not a replacement
 * for it. Use only inside the settlement transaction, after native authority.
 * If actors have since spent or moved stock, keep uncertainty rather than
 * invent a historical balance or replay the transfer. No game-table writes. */
export function materialTradePersistence(charactersSchema:string,
  dialect:CoreDialectConfig=resolveCoreDialect()):MaterialTradeAuthority['receipt']{
 const schema=z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/).parse(charactersSchema);
 return async(c,i,r)=>{
  if(r.persistence!=='committed')throw new WorkConflict('trade save not committed');
  const roles:Array<'supplier'|'recipient'>=['supplier','recipient'];
  roles.sort((a,b)=>i[a].character_guid-i[b].character_guid);
  for(const role of roles){
   const guid=i[role].character_guid;
   const [wallet]=await c.execute<RowDataPacket[]>(`SELECT money FROM \`${schema}\`.characters WHERE guid=? FOR SHARE`,[guid]);
   if(wallet.length!==1||Number(wallet[0]!.money)!==r[`${role}_money`].after)
    throw new WorkConflict('persisted trade wallet differs');
   // Matches pinned Player::GetItemCount(item,false) for the core's slot
   // layout: equipped/backpack (+keyring/currency on 3.3.5, profession and
   // child-equipment slots on Forever) and the equipped inventory bags.
   // Bank, bank bags, mail and auction custody are deliberately excluded.
   const [items]=await c.execute<RowDataPacket[]>(persistedItemCountSql(dialect,schema),[guid,i.terms.item_id]);
   let count=0;const seen=new Set<number>();
   for(const item of items){
    const stack=Number(item.guid),units=Number(item.count);
    if(!Number.isSafeInteger(stack)||stack<=0||seen.has(stack)||Number(item.owner_guid)!==guid||
      !Number.isSafeInteger(units)||units<=0||units>100000)throw new WorkConflict('persisted trade custody invalid');
    seen.add(stack);count+=units;
   }
   if(count!==r[`${role}_inventory`].after)throw new WorkConflict('persisted trade inventory differs');
  }
 };
}
