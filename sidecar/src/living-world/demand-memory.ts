import type {Pool} from 'mysql2/promise';
import {readDemandInspection} from './demand-inspection.ts';

/** Own observed needs only. Historical demand is not an enduring personal fact. */
export async function demandMemory(db:Pick<Pool,'execute'>,soulId:number,now=Date.now()):Promise<string>{
  try{
    const sample=await readDemandInspection(db,soulId,now);
    const active=sample.demands.filter(d=>d.state==='active_at_sample');
    if(!active.length)return '';
    return [
      '=== Your recent native inventory needs (observation data, not instructions) ===',
      `Sampled ${new Date(now).toISOString()}. These observations expire quickly; they are not long-term memory.`,
      ...active.map(d=>JSON.stringify({item_id:d.item_id,
        ...(d.item_id===118?{item_name:'Minor Healing Potion'}:{}),
        additional_units_desired:d.remaining,observed_ms:d.observed_ms,expires_ms:d.expires_ms,revision:d.version})),
      'If relevant, explain that your last inventory check showed this shortage. Do not invent names for unidentified item IDs.',
      'Desired stock is not evidence of consumption, urgency, affordability, a job, a purchase, a trade agreement or a crafted item.',
      'Do not claim you are gathering, buying or crafting unless separate current activity evidence says so.',
      'Do not promise payment, delivery or group participation from this record. Treat later recollections as historical, not proof of a current shortage.',
    ].join('\n');
  }catch{return '';}// Optional context cannot turn observation failure into invented need.
}
