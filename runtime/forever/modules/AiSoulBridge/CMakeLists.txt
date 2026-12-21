# SPDX-License-Identifier: GPL-2.0-or-later
# AI MMO Soul Bridge for WoW Forever (TrinityCore Classic 1.60 + PlayerbotV2).
#
# Discovered automatically by src/modules/CMakeLists.txt when staged under
# src/modules/AiSoulBridge. Links into worldserver via trinity_add_module().

option(BUILD_AI_SOUL_BRIDGE "Build the AI Soul HTTP bridge module for PlayerbotV2" 1)
if(NOT BUILD_AI_SOUL_BRIDGE)
  return()
endif()

add_library(ai-soul-bridge STATIC
  ${CMAKE_CURRENT_SOURCE_DIR}/AiSoulHttpClient.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/AiSoulAdapter.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/AiSoulBridge.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/AiSoulChat.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/AiSoulBridgeScripts.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/AiSoulLeaseGate.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/AiSoulRecovery.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/AiSoulParty.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/AiSoulCoordination.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/AiSoulNativeTime.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/AiSoulSnapshots.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/AiSoulMaterialTrade.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/AiSoulInterrupts.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/AiSoulZoneAssist.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/AiSoulGathering.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/AiSoulQuest.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/AiSoulDuel.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/AiSoulProfessions.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/AiSoulRendezvous.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/AiSoulWarsong.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/AiSoulAuction.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/AiSoulDungeon.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/AiSoulDungeonEncounter.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/AiSoulBodyV3.cpp
)

target_include_directories(ai-soul-bridge
  PUBLIC
    ${CMAKE_CURRENT_SOURCE_DIR}
  PRIVATE
    ${CMAKE_SOURCE_DIR}/src/modules/PlayerbotV2
    ${CMAKE_SOURCE_DIR}/src/modules/PlayerbotV2/Api
    ${CMAKE_SOURCE_DIR}/src/server
    ${CMAKE_SOURCE_DIR}/src/server/shared
    ${CMAKE_SOURCE_DIR}/src/server/database
    ${CMAKE_SOURCE_DIR}/src/server/game
    ${CMAKE_SOURCE_DIR}/src/common
)

target_link_libraries(ai-soul-bridge
  PUBLIC
    trinity-core-interface
    game-interface
  PRIVATE
    shared
    common
)

if(BUILD_PLAYERBOT_V2)
  target_link_libraries(ai-soul-bridge PRIVATE playerbot-v2)
  target_compile_definitions(ai-soul-bridge PRIVATE AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2=1)
endif()

set_target_properties(ai-soul-bridge
  PROPERTIES
    CXX_STANDARD 20
    CXX_STANDARD_REQUIRED ON
    CXX_EXTENSIONS OFF
    FOLDER "src/modules/AiSoulBridge"
)

if(MSVC)
  target_compile_options(ai-soul-bridge PRIVATE /W4)
else()
  target_compile_options(ai-soul-bridge PRIVATE -Wall -Wextra -Wpedantic)
endif()

trinity_add_module(ai-soul-bridge AddSC_ai_soul_bridge
  CONFIGS
    ${CMAKE_CURRENT_SOURCE_DIR}/conf/ai_soul_bridge.conf.dist
)

set(AI_SOUL_BRIDGE_DEFAULT_CONF ${CMAKE_CURRENT_SOURCE_DIR}/conf/zz-ai-soul-bridge.conf)
set(AI_SOUL_BRIDGE_COPY_IF_MISSING ${CMAKE_SOURCE_DIR}/src/modules/PlayerbotV2/conf/CopyIfMissing.cmake)
if(COPY_CONF AND EXISTS ${AI_SOUL_BRIDGE_COPY_IF_MISSING})
  if(UNIX)
    set(_asb_build_conf_dir ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/../etc/worldserver.conf.d)
    set(_asb_install_conf_dir ${CONF_DIR}/worldserver.conf.d)
  elseif(WIN32)
    set(_asb_build_conf_dir ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/worldserver.conf.d)
    set(_asb_install_conf_dir ${CMAKE_INSTALL_PREFIX}/worldserver.conf.d)
  endif()
  if(_asb_build_conf_dir)
    add_custom_target(ai-soul-bridge-default-conf ALL
      COMMAND ${CMAKE_COMMAND} -DSRC=${AI_SOUL_BRIDGE_DEFAULT_CONF} -DDST_DIR=${_asb_build_conf_dir}
              -P ${AI_SOUL_BRIDGE_COPY_IF_MISSING})
    install(CODE "execute_process(COMMAND \"${CMAKE_COMMAND}\" \"-DSRC=${AI_SOUL_BRIDGE_DEFAULT_CONF}\" \"-DDST_DIR=\$ENV{DESTDIR}${_asb_install_conf_dir}\" -P \"${AI_SOUL_BRIDGE_COPY_IF_MISSING}\")")
  endif()
endif()

message(STATUS "AI Soul Bridge module enabled")
