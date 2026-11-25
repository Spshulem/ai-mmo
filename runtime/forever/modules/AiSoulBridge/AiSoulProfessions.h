// SPDX-License-Identifier: GPL-2.0-or-later
// AiSoulProfessions - F13 professions / crafting and F14 reagent travel on WoW
// Forever (docs/ADAPTER_PROTOCOL_V2.md, "F13/F14 professions and reagent travel").
//
// Ports the 3.3.5 realm's native profession surface:
//   mod-ale-craft-recipe.patch          Player:ReadCraftRecipe        -> reader craft_inventory
//   mod-ale-craft-training(-quote)      Player:Quote/TrainCraftRecipe -> reader trainer_quote, lease train_recipe
//   mod-ale-craft-reagent-purchase      Player:Quote/BuyCraftReagent  -> reader reagent_quote, lease buy_reagent
//   AiMmoCraftCast.h + AiMmoSpellCompletion.h + azerothcore-spell-completion.patch
//                                        Player:StartCraftRecipe       -> lease craft (patch 0010 finish observer)
//   AiMmoReagentTravel.h + mod-playerbots-reagent-*.patch ("go reagent")  -> lease reagent_travel
//   ALE GetCreaturesInRange              -> reader nearby_npcs
// body_ready (25_profession_readiness.lua), item_holdings and craft_recipe are the material-trade family's readers
// (AiSoulMaterialTrade.cpp), shared; its craft_recipe uses ReadCraftRecipe below.
// and the travel/reagent groups of the objective snapshot
// (mod-playerbots-travel-snapshot.patch, -load-diagnostics-upgrade.patch).

#pragma once

#include "AiSoulProfessionsCore.h"

#include <cstdint>
#include <optional>
#include <string>

class Player;

namespace AiSoul
{

class Adapter;

namespace Professions
{

void Register(Adapter& adapter);

/**
 * Player:ReadCraftRecipe (mod-ale-craft-recipe.patch): a known recipe of a Classic crafting skill with one deterministic
 * CREATE_ITEM output and at least one reagent (world thread). Shared with the material-trade family's `craft_recipe`.
 */
std::optional<Recipe> ReadCraftRecipe(Player* player, std::uint32_t spellId);
/** {spell_id, skill_id, required_rank, output: {item_id, count}, reagents: [{item_id, count}]} */
std::string RecipeJson(Recipe const& recipe);

} // namespace Professions
} // namespace AiSoul
