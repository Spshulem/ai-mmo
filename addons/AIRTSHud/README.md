# AIRTSHud 1.0.0

`AIRTSHud` is the tracked WoW 3.3.5a interface for AI MMO RTS matches. It
consumes the versioned `AIMMO_RTS` addon protocol and keeps `.rts` chat commands
as a complete fallback.

## Install

```bash
./install.sh "/path/to/World of Warcraft 3.3.5a"
```

Restart WoW or reload the UI, then enable **AI MMO RTS HUD** on the character
selection AddOns screen. Use `/airts help`; Shift-drag the top panel to move it.

The frame anchors to the screen, scales from a 1280×720 reference, clamps to a
24-pixel safe margin, and saves a visible position. It uses event-driven state
updates rather than per-frame polling.
