import {expect,test} from "bun:test";
import {randomUUID} from "node:crypto";
import {NativeSessionSchema,sessionUpdate} from "./native-sessions.ts";
import {payloadHash} from "./actions.ts";
const s={boot_id:randomUUID(),soul_id:7,character_guid:70,generation:1,sequence_number:1,online:true,is_bot:true as const,observed_ms:1000};
const prior={...s,payload_hash:payloadHash(s)};
test("observations are fresh and duplicate safe",()=>{
  expect(sessionUpdate(null,s,1000)).toBe("update");expect(sessionUpdate(prior,s,1000)).toBe("duplicate");
  expect(()=>sessionUpdate(prior,{...s,online:false},1000)).toThrow();
  expect(()=>sessionUpdate(null,s,40000)).toThrow();
});
test("relog requires new generation; old messages cannot restore session",()=>{
  // A logout may end its own login generation (protocol v2 counts logins); it cannot move to another body.
  expect(sessionUpdate(prior,{...s,sequence_number:2,online:false},1000)).toBe("update");
  expect(()=>sessionUpdate(prior,{...s,sequence_number:2,online:false,character_guid:71},1000)).toThrow();
  const loggedOut={...prior,sequence_number:2,online:false};
  expect(()=>sessionUpdate(loggedOut,{...s,sequence_number:3,online:true},1000)).toThrow();
  expect(sessionUpdate(loggedOut,{...s,generation:2,sequence_number:3,online:true},1000)).toBe("update");
  expect(sessionUpdate(prior,{...s,generation:2,sequence_number:2,online:false},1000)).toBe("update");
  expect(()=>sessionUpdate({...prior,generation:3,sequence_number:4},{...s,sequence_number:5},1000)).toThrow();
  expect(()=>sessionUpdate({...prior,sequence_number:4},{...s,sequence_number:2},1000)).toThrow();
});
test("human or arbitrary payloads cannot become native sessions",()=>{
  expect(NativeSessionSchema.safeParse({...s,is_bot:false}).success).toBe(false);
  expect(NativeSessionSchema.safeParse({...s,command:"anything"}).success).toBe(false);
});
