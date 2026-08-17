// Compatibility export for the existing stationary-NPC route. The shared
// implementation lives at src/conversation.ts so Playerbots and NPCs use the
// same memory/reflection/gossip pipeline.
export * from "../conversation.ts";
