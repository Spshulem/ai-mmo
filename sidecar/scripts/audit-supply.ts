import {pool,closePool} from '../src/db.ts';
import {auditSupply} from '../src/living-world/supply-audit.ts';
try{
 const cohort=(process.env.LIVING_WORLD_COHORT??'').split(',').filter(Boolean).map(Number);
 console.log(JSON.stringify(await auditSupply(pool(),cohort)));
}catch{
 console.error('Supply audit unavailable: check cohort and database configuration privately.');
 process.exitCode=1;
}finally{await closePool();}
