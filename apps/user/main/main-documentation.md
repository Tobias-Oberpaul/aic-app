# main
Run the host bridge, Electron lifecycle, agent adapters and firmware updates.

- `README.md` — Provides the local entry points and task routes.
- `main.cjs` — Manages the window, tray, IPC and bridge lifecycle.

Related documentation [desktop runtime](desktop-runtime-documentation.md).

<!-- resource-bound:index:start -->
## Navigation

- Parent directory [user/](../user-documentation.md)
- Group [adpcm](adpcm-documentation.md) — Decodes the Companion's IMA ADPCM voice lines to PCM.
- Group [bridge](bridge-documentation.md) — Document desktop bridge and device transports in this area.
- Group [client](client-documentation.md) — Loopback HTTP client.
- Group [codex-chat-voice](codex-chat-voice-documentation.md) — Discovers local Codex chats and submits voice prompts to the selected conversation.
- Group [config](config-documentation.md) — Manages settings and executable discovery.
- Group [firmware-update](firmware-update-documentation.md) — Firmware update without a cable (POST /v1/firmware), see firmware OTA.
- Group [hooks](hooks-documentation.md) — Document desktop agent hook setup in this area.
- Group [kiro-extension](kiro-extension-documentation.md) — Packs the AI Companion Voice extension as a VSIX and installs it into the Kiro IDE.
- Group [kiro-ide-chat-voice](kiro-ide-chat-voice-documentation.md) — Lists open Kiro IDE windows as voice targets and submits the transcript to the pinned window.
- Group [kit-launcher](kit-launcher-documentation.md) — Manages Windows shortcuts and the macOS app bundle and LaunchAgent. Setup preserves the existing login preference.
- Group [loopback-chat-voice](loopback-chat-voice-documentation.md) — Finds supported local Kiro ACP and Claude connections and forwards prompts to their selected chats.
- Group [preload](preload-documentation.md) — Exposes the renderer-facing IPC API.
- Group [releases](releases-documentation.md) — Compares desktop builds with public main and verifies firmware updates.
- Group [source-update](source-update-documentation.md) — Stage and apply source-checkout App updates with automatic restart and recovery.
- Group [transports](transports-documentation.md) — Serial and BLE byte streams (BLE also writes update data).
- Group [voice](voice-documentation.md) — Document desktop speech and agent dispatch in this area.
- Group [voice-resources](voice-resources-documentation.md) — Temporarily release local Whisper models for an external GPU producer.
- Group [whisper-model](whisper-model-documentation.md) — Download, progress and integrity verification for large-v3.
- Topic [desktop-runtime](desktop-runtime-documentation.md) — Electron lifecycle and IPC
<!-- resource-bound:index:end -->
