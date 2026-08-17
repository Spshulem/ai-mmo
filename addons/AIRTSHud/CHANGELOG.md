# Changelog

## 1.0.1 — 2026-08-16

- Hide the RTS HUD by default while no match is active and preserve explicit
  `/airts show`, `/airts hide`, and `/airts toggle` preview controls.
- Hide the main HUD and clear its terminal match identity after acknowledging
  match completion, allowing the next match to connect without reloading.
- Keep the result panel visible after cleanup and dismiss it when the next
  match starts.

## 1.0.0 — 2026-08-14

- Added protocol v1 envelope, acknowledgements, sequence buffering, reconnect,
  checksummed snapshot chunking, and explicit incompatibility state.
- Added anchored resource/timer/objective, selection, production queue, alerts,
  command palette, result panel, saved positioning, scaling, and chat fallback.
- Added keyboard-binding entry points and deterministic protocol/layout fixtures.
