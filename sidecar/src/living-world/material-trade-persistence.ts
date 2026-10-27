import {z} from 'zod';
import type {RowDataPacket} from 'mysql2/promise';
import type {MaterialTradeAuthority} from './material-trade-store.ts';
import {WorkConflict} from './actions.ts';

/** Read-only corroboration of the native commit callback, not a replacement
 * for it. Use only inside the settlement transaction, after native authority.
 * If actors have since spent or moved stock, keep uncertainty rather than
 * invent a historical balance or replay the transfer. No game-table writes. */
export function materialTradePersistence(charactersSchema:string):MaterialTradeAuthority['receipt']{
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
   // Matches pinned Player::GetItemCount(item,false): equipped/backpack slots,
   // keyring/currency slots and contents of the four equipped inventory bags.
   // Bank, bank bags, mail and auction custody are deliberately excluded.
   const [items]=await c.execute<RowDataPacket[]>(`SELECT ii.guid,ii.count,ii.owner_guid
    FROM \`${schema}\`.character_inventory ci JOIN \`${schema}\`.item_instance ii ON ii.guid=ci.item
    LEFT JOIN \`${schema}\`.character_inventory bag ON bag.guid=ci.guid AND bag.item=ci.bag AND bag.bag=0
    WHERE ci.guid=? AND ii.itemEntry=? AND (
      (ci.bag=0 AND (ci.slot<39 OR (ci.slot>=86 AND ci.slot<150)))
      OR (ci.bag<>0 AND bag.slot>=19 AND bag.slot<23)) FOR SHARE`,[guid,i.terms.item_id]);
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
