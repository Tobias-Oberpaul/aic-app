# voice
Document agent voice controls and diagnostics in this area.

[Folder index](README.md)

## Contents

- [`voice.jsx`](voice.jsx) — Chat routing, speech commands, local model setup and diagnostics inside Connections.

## How it fits together

The Connections page separates speaking to an agent from wake-word commands for the Companion. A
project folder is not required for starting a voice session.

The Speech diagnostics disclosure contains the Whisper runtime and model
details as well as latency measurements when available. Model download,
progress, cancellation and retry remain directly accessible in Speak to agents when needed. The closed diagnostics disclosure and command-recognition switch render before config arrives so normal ready-state loading does not insert those controls. Companion voice commands explains German wake-word commands, optional host recognition and percentage adjustments separately from middle-button agent dictation.

## Chat selection

The chat target lists titled Codex Desktop chats, Kiro chats observed by the
ACP proxy, and reachable Claude Code channels.
The host owns the selection shared by the app and the ESP. Automatic mode
uses the latest chat. A manually selected chat stays selected across app
restarts. An unavailable pinned chat does not redirect an incoming recording.
The host verifies and pins the destination at the start of push-to-talk.

## Temporary speech pause

When bridge health reports `voiceGpuPaused`, the existing Message component explains that recognition is temporarily unavailable and will resume automatically. The normal hold-to-speak hint is hidden until restoration. No saved user switch or chat choice is changed.
