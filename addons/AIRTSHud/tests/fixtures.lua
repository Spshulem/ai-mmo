-- Deterministic wire fixtures consumed by AIRTSHud's headless protocol tests.
-- The production addon does not load this file from its TOC.

AIRTSHudTestFixtures = {
    welcome = {
        matchId = "match-1",
        epoch = 3,
        sequence = 1,
        messageType = "WELCOME",
        values = { arena = "Westfall Plains", team = "team_a", commander = "human" },
    },
    deltas = {
        { values = { state_version = 2, gold = 100, wood = 50 } },
        { values = { state_version = 3, gold = 150 } },
    },
    resolutions = {
        { width = 1024, height = 768 },
        { width = 1280, height = 720 },
        { width = 1920, height = 1080 },
        { width = 2560, height = 1440 },
        { width = 3440, height = 1440 },
    },
    duplicate = {
        initialSequence = 10,
        messages = {
            "1|match-a|2|11|DELTA|gold%3D225",
            "1|match-a|2|11|DELTA|gold%3D225",
        },
        expectedSequence = 11,
    },
    stale = {
        initialEpoch = 3,
        messages = { "1|match-a|2|20|DELTA|wood%3D125" },
        expectedError = "stale_epoch",
    },
    reordered = {
        initialSequence = 20,
        messages = {
            "1|match-a|3|22|DELTA|stone%3D140",
            "1|match-a|3|21|DELTA|wood%3D130",
        },
        expectedSequence = 22,
    },
    chunked = {
        snapshotId = "snapshot-7",
        payload = string.rep("gold=200;wood=100;stone=100;", 12),
        deliveryOrder = { 3, 1, 2 },
        duplicatePart = 1,
    },
    reconnect = {
        initialEpoch = 3,
        messages = {
            "1|match-a|4|1|WELCOME|arena%3DWestfall%2520Plains%3Bteam%3Da",
            "1|match-a|4|2|SNAPSHOT|state_version%3D9%3Bgold%3D200",
        },
        expectedEpoch = 4,
        expectedSequence = 2,
    },
    mismatch = {
        messages = { "999|match-a|3|21|DELTA|gold%3D999" },
        expectedError = "protocol_mismatch",
        expectedConnection = "incompatible",
    },
}

return AIRTSHudTestFixtures
