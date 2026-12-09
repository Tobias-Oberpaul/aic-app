# kiro-ide-chat-voice
Lists open Kiro IDE windows as voice targets and submits the transcript to the pinned window.
- `kiro-ide-chat-voice.cjs` — Lists open Kiro IDE windows as voice targets and submits the transcript to the pinned window.
- `kiro-ide-chat-voice.test.cjs` — Covers window discovery, stale files, delivery and the extension's loopback server.
Related documentation [voice](voice-documentation.md).
[Local navigation](main-documentation.md)

Each Kiro window with the extension writes `<id>.json` (port, token, workspace name, focus) into `kiro-windows/` in the app's user data folder. The adapter reads that folder every 1.5 s and on each ESP capture offer. It removes files of ended processes. A focused window counts as active now; other windows count from their last focus change. `ChatVoice` compares this with the other agents and pins the newest target for the recording.

On release the adapter posts `{ sessionId, text }` with the window's bearer token to `127.0.0.1:<port>/prompt`. Acceptance is a handoff (`submitted`): Kiro has put the prompt into the chat, and the reply follows in the IDE.

The app installs the extension itself, see [kiro-extension](kiro-extension-documentation.md).
