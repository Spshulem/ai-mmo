local bodies={}
function CreateLuaEvent()return 1 end
function HttpRequest(_,_,body,_,_,callback)
 bodies[#bodies+1]=body;callback(200,'{}',{})
end
dofile('lua/scripts/00_bootstrap.lua')
dofile('lua/scripts/25_production_json.lua')
AI_MMO.SIDECAR_TOKEN='fixture-token'
local encode,decode=AI_MMO.json_encode,AI_MMO.production_decode
for _,n in ipairs({0,1,-1,0.1,1e-200,9007199254740991,-9007199254740991,
 6150,-1057.43994140625,402.97198486328125})do
 assert(decode(encode(n))==n,'number must survive real encoder/decoder unchanged')
end
local terms={kind='rendezvous',meeting={spawn_id=123,map_id=571,phase_mask=1,
 x=6150,y=-1057.43994140625,z=402.97198486328125}}
assert(AI_MMO.sidecar_post_async('/living-world/native/rendezvous/evidence',{terms=terms},nil,function()end))
assert(AI_MMO.production_equal(decode(bodies[1]).terms,terms),'HTTP must preserve exact meeting terms')
assert(AI_MMO.HTTP_INFLIGHT==0)
for _,n in ipairs({math.huge,-math.huge,0/0})do
 assert(not pcall(encode,n))
 local called=0
 local ok,reason=AI_MMO.sidecar_post_async('/fixture',{value=n},nil,function(status,_,headers)
  called=called+1;assert(status==0 and headers.error=='invalid_json_body')
 end)
 assert(not ok and reason=='invalid_json_body' and called==1)
 assert(#bodies==1 and AI_MMO.HTTP_INFLIGHT==0,'invalid JSON must not send or leak a slot')
end
print('PASS exact JSON numeric contracts, real HTTP round trip, nonfinite rejection and slot accounting')
