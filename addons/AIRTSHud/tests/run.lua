local scriptPath = debug.getinfo(1, "S").source:sub(2)
local testDir = scriptPath:match("(.*/)")

dofile(testDir .. "protocol_test.lua")
dofile(testDir .. "layout_test.lua")
dofile(testDir .. "server_transport_test.lua")
print("AIRTSHud tests: PASS")
