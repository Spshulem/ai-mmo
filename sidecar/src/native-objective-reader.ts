import {createConnection,type Socket} from "node:net";
import {parseNativeObjective} from "./native-objective.ts";
import {parseNativeQuestCancellation} from "./native-quest-cancellation.ts";
import {parseNativeActivity} from "./native-activity.ts";
import {resolveCoreDialect} from "./core-dialect.ts";
import {readAdapterSnapshot,type SnapshotReader} from "./adapter/native-snapshots.ts";

let pending=0;
const defaults=()=>({
  enabled:process.env.NATIVE_OBJECTIVE_ENABLED==="1",
  host:process.env.NATIVE_OBJECTIVE_HOST??"ac-pb-worldserver",
  port:Number(process.env.NATIVE_OBJECTIVE_PORT??8888),
});
type Failure={available:false;reason:string};
/** The verb is chosen only by the fixed read-only exports below. */
async function readSnapshot<T>(guid:number,options:ReturnType<typeof defaults>,verb:"objective"|"questcancellation"|"activity",parse:(text:string)=>T):Promise<T|Failure>{
  if(!options.enabled)return {available:false,reason:"disabled"};
  if(!Number.isSafeInteger(guid)||guid<=0||guid>0xffffffff||!Number.isInteger(options.port)||options.port<1||options.port>65535)
    return {available:false,reason:"invalid"};
  if(pending>=4)return {available:false,reason:"busy"};
  pending++;
  // Forever: the same line from the engine's adapter reader (no remote command port).
  if(resolveCoreDialect().dialect==="forever"){
    const reader:SnapshotReader=verb==="questcancellation"?"quest_cancellation":verb;
    try{
      const r=await readAdapterSnapshot(guid,reader);
      if("reason" in r)return {available:false,reason:r.reason};
      if(r.text.length>1024)return {available:false,reason:"invalid"};
      try{return parse(r.text);}catch{return {available:false,reason:"invalid"};}
    }catch{return {available:false,reason:"unreachable"};}
    finally{pending--;}
  }
  return new Promise(resolve=>{
    let socket:Socket|undefined,settled=false,buffer=Buffer.alloc(0);
    const deadline=setTimeout(()=>finish({available:false,reason:"timeout"}),1000);
    const finish=(result:T|Failure)=>{
      if(settled)return;settled=true;clearTimeout(deadline);socket?.destroy();pending--;resolve(result);
    };
    try{
      socket=createConnection({host:options.host,port:options.port});
      socket.on("connect",()=>socket!.write(`${verb},${guid}\n`));
      socket.on("data",chunk=>{
        if(settled)return;
        const bytes=typeof chunk==="string"?Buffer.from(chunk):chunk;
        if(buffer.length+bytes.length>1024){finish({available:false,reason:"invalid"});return;}
        buffer=Buffer.concat([buffer,bytes]);
        const end=buffer.indexOf(10);
        if(end>=0){try{finish(parse(buffer.subarray(0,end).toString("utf8")));}catch{finish({available:false,reason:"invalid"});}}
      });
      socket.on("error",()=>finish({available:false,reason:"unreachable"}));
      socket.on("close",()=>finish({available:false,reason:"incomplete"}));
    }catch{finish({available:false,reason:"unreachable"});}
  });
}
export function readNativeObjective(guid:number,options=defaults()){
  return readSnapshot(guid,options,"objective",parseNativeObjective);
}
export function readNativeQuestCancellation(guid:number,options=defaults()){
  return readSnapshot(guid,options,"questcancellation",parseNativeQuestCancellation);
}
export function readNativeActivity(guid:number,options=defaults()){
  return readSnapshot(guid,options,"activity",parseNativeActivity);
}
