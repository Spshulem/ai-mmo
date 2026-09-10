AI_MMO={};assert(loadfile('lua/scripts/25_production_json.lua'))()
local decode,equal=AI_MMO.production_decode,AI_MMO.production_equal
assert(equal(decode('{"duplicate":false,"intent":{"inputs":[{"item_id":1,"count":2}]}}'),
    {duplicate=false,intent={inputs={{item_id=1,count=2}}}}))
assert(not equal({a=1},{a=1,b=2}))
for _,raw in ipairs({'{"a":1,"a":2}','{"a":false,"a":true}','{"a":01}',
    '{"a":9007199254740992}','{"a":-9007199254740992}','{"a":1} trailing',
    '1.','1e','1e+','1e999','--1','+1','-.1','-01','NaN','Infinity','[null,]',
    '[1,]','{"a":1,}','{"a":"\\u0061"}','"unterminated','{"a":truefalse}',
    string.rep('[',14)..'0'..string.rep(']',14),string.rep(' ',16385)}) do assert(decode(raw)==nil,raw) end
assert(decode('{"a":0,"b":true}').a==0)
assert(decode(' {"s":"a\\n\\\"b"} ').s=='a\n"b')
local plan=decode('{"demand_revision":null,"supply_candidates":[],"command_authorized":false}')
assert(plan and plan.demand_revision==AI_MMO.production_null and #plan.supply_candidates==0)
assert(type(plan.demand_revision)~='table' and plan.command_authorized==false)
assert(#decode('[null,1,null]')==3 and decode('[null,1,null]')[2]==1)
assert(not equal({a=AI_MMO.production_null},{}) and not equal(AI_MMO.production_null,{}))
local point=decode('{"x":6150,"y":-1057.43994140625,"z":402.97198486328125,"small":1e-3}')
assert(point.y==-1057.43994140625 and point.z==402.97198486328125 and point.small==0.001)
assert(decode('1.0')==1 and decode('-1')==-1 and decode('1E+2')==100)
print('PASS: bounded production acknowledgement decoding, nested equality and malformed/ambiguous rejection')
