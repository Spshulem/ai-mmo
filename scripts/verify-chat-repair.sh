#!/usr/bin/env bash
# Run on the test host with Lua 5.2; does not connect to the live game.
set -euo pipefail
cd "$(dirname "$0")/.."
lua5.2 lua/tests/chat_runtime_test.lua
lua5.2 lua/tests/client_text_test.lua
lua5.2 lua/tests/planning_http_test.lua
lua5.2 lua/tests/directed_say_test.lua
lua5.2 lua/tests/whisper_delivery_test.lua
lua5.2 lua/tests/public_chat_loop_test.lua
lua5.2 lua/tests/playerbot_group_test.lua
lua5.2 lua/tests/playerbot_coordination_test.lua
lua5.2 lua/tests/playerbot_program_test.lua
lua5.2 lua/tests/quest_pairing_test.lua
lua5.2 lua/tests/quest_pair_trial_test.lua
lua5.2 lua/tests/owned_auction_trial_test.lua
lua5.2 lua/tests/native_activity_audit_test.lua
lua5.2 lua/tests/soul_progress_test.lua
lua5.2 lua/tests/soul_duel_test.lua
