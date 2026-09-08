import {expect,test} from "bun:test";
import {createServer,type Socket} from "node:net";
import {readNativeObjective,readNativeQuestCancellation,readNativeActivity} from "./native-objective-reader.ts";

async function serverTest(handler:(socket:Socket)=>void,run:(port:number)=>Promise<void>){
  const sockets=new Set<Socket>();
  const server=createServer(socket=>{sockets.add(socket);socket.on("close",()=>sockets.delete(socket));handler(socket);});
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  try{await run((server.address() as {port:number}).port);}
  finally{for(const socket of sockets)socket.destroy();await new Promise<void>(resolve=>server.close(()=>resolve()));}
}
const options=(port:number)=>({enabled:true,host:"127.0.0.1",port});
test("activity reader only sends a fixed read-only verb",async()=>{
  await serverTest(socket=>socket.once("data",data=>{
    expect(data.toString()).toBe("activity,42\n");
    socket.end("unsupported\n");
  }),async port=>expect(await readNativeActivity(42,options(port))).toEqual({available:false,reason:"invalid"}));
  expect(await readNativeActivity(42,{...options(1),enabled:false})).toEqual({available:false,reason:"disabled"});
});
test("fixed objective verb and fragmented response",async()=>{
  await serverTest(socket=>socket.once("data",data=>{
    expect(data.toString()).toBe("objective,42\n");
    socket.write("format=native-objective-v1 ");
    setTimeout(()=>socket.end("unavailable=1\n"),5);
  }),async port=>expect(await readNativeObjective(42,options(port))).toEqual({available:false,reason:"not_observed"}));
});
test("disabled and invalid inputs fail before connection",async()=>{
  expect(await readNativeObjective(1,{...options(1),enabled:false})).toEqual({available:false,reason:"disabled"});
  for(const guid of [0,-1,1.5,NaN,0x100000000])expect(await readNativeObjective(guid,options(1))).toEqual({available:false,reason:"invalid"});
});
test("cancellation reader uses only its fixed read-only verb",async()=>{
  await serverTest(socket=>socket.once("data",data=>{
    expect(data.toString()).toBe("questcancellation,42\n");
    socket.end("format=native-quest-cancellation-v1 unavailable=1\n");
  }),async port=>expect(await readNativeQuestCancellation(42,options(port))).toEqual({available:false,reason:"not_observed"}));
});
test("oversized and incomplete transport fails closed",async()=>{
  for(const [wire,reason] of [["x".repeat(1025),"invalid"],["format=partial","incomplete"]]){
    await serverTest(socket=>socket.once("data",()=>socket.end(wire)),async port=>{
      expect(await readNativeObjective(1,options(port))).toEqual({available:false,reason});
    });
  }
});
test("absolute deadline and concurrency bound release their slots",async()=>{
  await serverTest(()=>{},async port=>{
    const requests=Array.from({length:4},()=>readNativeObjective(1,options(port)));
    expect(await readNativeObjective(1,options(port))).toEqual({available:false,reason:"busy"});
    expect(await readNativeQuestCancellation(1,options(port))).toEqual({available:false,reason:"busy"});
    for(const result of await Promise.all(requests))expect(result).toEqual({available:false,reason:"timeout"});
  });
  await serverTest(socket=>socket.once("data",()=>socket.end("format=native-objective-v1 unavailable=1\n")),async port=>{
    expect(await readNativeObjective(1,options(port))).toEqual({available:false,reason:"not_observed"});
  });
});
