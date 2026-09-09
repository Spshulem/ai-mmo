AI_MMO={};assert(loadfile('lua/scripts/25_production_json.lua'))()
local decode,equal=AI_MMO.production_decode,AI_MMO.production_equal
assert(equal(decode('{"duplicate":false,"intent":{"inputs":[{"item_id":1,"count":2}]}}'),
    {duplicate=false,intent={inputs={{item_id=1,count=2}}}}))
assert(not equal({a=1},{a=1,b=2}))
for _,raw in ipairs({'{"a":1,"a":2}','{"a":false,"a":true}','{"a":01}','{"a":1.0}',
    '{"a":1e2}','{"a":null}','{"a":-1}','{"a":9007199254740992}','{"a":1} trailing',
    '[1,]','{"a":1,}','{"a":"\\u0061"}','"unterminated','{"a":truefalse}',
    string.rep('[',14)..'0'..string.rep(']',14),string.rep(' ',16385)}) do assert(decode(raw)==nil,raw) end
assert(decode('{"a":0,"b":true}').a==0)
assert(decode(' {"s":"a\\n\\\"b"} ').s=='a\n"b')
print('PASS: bounded production acknowledgement decoding, nested equality and malformed/ambiguous rejection')
