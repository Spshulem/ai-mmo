// Human login/logout feeds the pause-when-empty counter.

import { recordPlayerLogin, recordPlayerLogout } from "../../routes/world-presence.ts";
import type { Controller } from "../runtime.ts";

export const presenceController: Controller<"player.login" | "player.logout"> = {
  name: "presence",
  feature: "presence",
  kinds: ["player.login", "player.logout"],
  handle(_ctx, event) {
    if (event.player.is_bot) return;
    if (event.kind === "player.login") recordPlayerLogin();
    else recordPlayerLogout();
  },
};
