// SPDX-License-Identifier: GPL-2.0-or-later
// F16 meetings and rendezvous on WoW Forever (docs/ADAPTER_PROTOCOL_V2.md, "F16 meetings and rendezvous").
//
//   reader  meeting_site_candidates  30_meeting_sites.lua: the bounded nearby anchors (GetCreaturesInRange(100) x 32 per actor)
//   reader  meeting_site             AiMmoRendezvousLua.h ReadMeetingSite
//   reader  rendezvous_readiness     AiMmoRendezvousLua.h ReadRendezvousReadiness (+ the actor's position for a decline)
//   reader  rendezvous_pair          AiMmoRendezvousLua.h ReadRendezvousPair (the watch's per-second pair sample)
//   reader  delivery_stock           31_meeting_site_publish.lua hasDeliveryStock + 38_dynamic_delivery.lua stack()
//   lease   rendezvous_permit        AiMmoRendezvousLua.h InstallRendezvousPermit (immediate)
//   lease   rendezvous_pair          AiMmoRendezvousLua.h StartRendezvousPair: both legs, on the PlayerbotV2 soul hold
//   lease   rendezvous_cancel        AiMmoRendezvousLua.h CancelRendezvousPair (immediate)
//
// The two legs are the 3.3.5 AiMmoRendezvousTarget: actor-owned, observed every world update, driven by this
// family's ground motor (Playerbot::API::move_to along PlayerbotV2's walking travel graph) while the body's soul
// hold suppresses PlayerbotV2's own autonomy. Classic has no flying mounts: every leg is ground travel.
//
// Also installs AiSoul::MaterialTrade::SetMeetingPermitCheck (3.3.5 MeetingPermitRegistry().Allows) and the
// rendezvous fields of the objective snapshot (mod-playerbots-rendezvous.patch).

#pragma once

namespace AiSoul
{

class Adapter;

void RegisterRendezvousFamily(Adapter& adapter);

} // namespace AiSoul
