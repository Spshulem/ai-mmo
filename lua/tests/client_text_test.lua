AI_MMO={}
local file=assert(io.open('lua/scripts/00_bootstrap.lua','r'))
local source=file:read('*a');file:close()
local start=assert(source:find('local CLIENT_TEXT_REPLACEMENTS',1,true))
local stop=assert(source:find('-- Tiny JSON encoder',start,true))
assert(loadstring(source:sub(start,stop-1)))()
local link='|cff1eff00|Hitem:774:0:0:0|h[Malachite]|h|r'
assert(AI_MMO.client_text('Got '..link..', now we\195\162\226\130\172\226\132\162re talking.')=='Got '..link..", now we're talking.")
assert(AI_MMO.client_text('we\226\128\153re')=="we're")
assert(AI_MMO.client_text('hey\226\128\166')=='hey...')
print('client text encoding tests: PASS')
