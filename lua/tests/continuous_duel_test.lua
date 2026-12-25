local now=1000;os.time=function()return now end
local guids={};for i=101,200 do guids[#guids+1]=tostring(i)end
local enabled='1'
os.getenv=function(key)if key=='AI_MMO_FIXED_COHORT_SIZE' then return nil end;if key=='AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS' then return table.concat(guids,',')end;return enabled end
function CreateLuaEvent()end
local boot='11111111-1111-4111-8111-111111111111'
local calls,reads,events=0,{},{}
local claimCb,dispatchCb,receipts=nil,nil,{}
local actor,peer,outside={guid=101,soul=1,generation=7,native=9},{guid=102,soul=2,generation=8,native=10},{guid=999,soul=999}
for _,p in ipairs({actor,peer,outside}) do
    function p:GetGUIDLow()return self.guid end
    function p:GetPlayersInRange()return {outside,peer}end
    function p:ReadSoulDuelObservation(other)
        assert(other~=outside,'outside-cohort native sampling');reads[#reads+1]=other.guid
        return {character_guid=self.guid,peer_character_guid=other.guid,native_generation=self.native,peer_native_generation=other.native,
            map_id=0,actor_phase_mask=1,peer_phase_mask=1,distance_yards=8,outdoor_solo_bot_pair=true,
            execution_available=true,evidence_source='native_duel_peer'}
    end
    function p:ExecuteSoulDuelPair(other,pair,id,otherId,b,native,otherNative,expiry,map,phase,otherPhase)
        assert(self==actor and other==peer and b==boot and native==9 and otherNative==10 and expiry==1120000)
        assert(map==0 and phase==1 and otherPhase==1);calls=calls+1;return true
    end
    function p:ReadSoulDuelReceipt()return receipts[self.guid]end
end
AI_MMO={native_sessions={boot_id=boot,ready=false},cached_playerbot_soul=function(p)return p.soul end,
    chat_runtime={capture=function(p)return {guid=p.guid}end,generation=function(p)return p.generation end,
        resolve=function(ref)if ref.guid==101 then return actor elseif ref.guid==102 then return peer end end},
    production_decode=function(raw)return raw end,
    sidecar_post_async=function(path,input,_,cb)
        assert(#input.observations==2 and input.boot_id==boot)
        if path=='/soul/life/duel-pairs/claim' then claimCb=cb else assert(path=='/soul/life/duel-pairs/dispatch');dispatchCb=cb end
        return true end,
    soul_progress={enqueue_native_event=function(p,soul,kind,_,payload,time)
        assert(p.soul==soul);events[#events+1]={soul=soul,kind=kind,payload=payload,time=time};return true end}}
dofile('lua/scripts/12_continuous_duel.lua')
local D=AI_MMO.continuous_duel
assert(#D.opportunities(actor,1,boot)==1 and #reads==1)
local pair={pair_id='00000000-0000-4000-8000-000000000010',bindings={}}
for i,p in ipairs({actor,peer}) do
    local other=i==1 and peer or actor
    pair.bindings[i]={pairId=pair.pair_id,leaseId=string.format('00000000-0000-4000-8000-%012d',i),
        peerLeaseId=string.format('00000000-0000-4000-8000-%012d',3-i),bootId=boot,soulId=p.soul,peerSoulId=other.soul,
        activityId=string.format('00000000-0000-4000-8000-%012d',20+i),activityVersion=1,characterGuid=p.guid,peerCharacterGuid=other.guid,
        actorGeneration=p.generation,peerActorGeneration=other.generation,nativeGeneration=p.native,peerNativeGeneration=other.native,
        mapId=0,actorPhaseMask=1,peerPhaseMask=1,issuedAtMs=1000000,expiresAtMs=1120000,dispatchAuthorizedAtMs=0}
end
assert(D.claim(actor,peer,1,2,boot));claimCb(200,pair);claimCb(200,pair)
assert(calls==0,'a claim is not native dispatch')
dispatchCb(200,pair);dispatchCb(200,pair);assert(calls==1,'native admission cannot replay duplicate callbacks')
D.drive();assert(#events==0,'admission is not duel completion')
local function receipt(p,other,i)
    return {lease_id=pair.bindings[i].leaseId,peer_lease_id=pair.bindings[3-i].leaseId,pair_id=pair.pair_id,boot_id=boot,
        native_generation=p.native,peer_native_generation=other.native,character_guid=p.guid,peer_character_guid=other.guid,
        phase='completed',reason='native_duel_damage_win',requested_at_ms=1000100,started_at_ms=1000200,ended_at_ms=1000300,
        arbiter_guid='42',end_type=1,winner_character_guid=101,native_damage_finish=true}
end
receipts[101]=receipt(actor,peer,1);D.drive();assert(#events==0,'one-sided receipts cannot certify completion')
receipts[102]=receipt(peer,actor,2);receipts[102].winner_character_guid=102
D.drive();assert(#events==0,'contradictory native winners cannot certify completion')
receipts[102].winner_character_guid=101;D.drive()
assert(#events==2 and events[1].soul==1 and events[2].soul==2 and events[1].time==1000300 and events[2].time==1000300)
assert(events[1].payload.peer_duel_receipt.lease_id==pair.bindings[2].leaseId)
D.drive();assert(#events==2 and calls==1,'terminal delivery never replays gameplay')
pair.pair_id='00000000-0000-4000-8000-000000000011'
for i,b in ipairs(pair.bindings) do b.pairId=pair.pair_id;b.leaseId=string.format('00000000-0000-4000-8000-%012d',30+i);
    b.peerLeaseId=string.format('00000000-0000-4000-8000-%012d',33-i)end
assert(D.claim(actor,peer,1,2,boot));claimCb(200,pair);peer.generation=9;dispatchCb(200,pair)
assert(calls==1,'peer replacement before dispatch denies the whole pair');peer.generation=8
pair.pair_id='00000000-0000-4000-8000-000000000012'
for _,b in ipairs(pair.bindings)do b.pairId=pair.pair_id end
assert(D.claim(actor,peer,1,2,boot));claimCb(200,pair);AI_MMO.native_sessions.boot_id='new-boot';dispatchCb(200,pair)
assert(calls==1,'restart denies the whole pair')
AI_MMO.native_sessions.boot_id=boot;enabled='0'
assert(#D.opportunities(actor,1,boot)==0 and not D.claim(actor,peer,1,2,boot),'feature off cannot offer or dispatch')
print('Continuous duel: fixed cohort, two approvals, one-shot pair, reciprocal native receipts and restart PASS')
