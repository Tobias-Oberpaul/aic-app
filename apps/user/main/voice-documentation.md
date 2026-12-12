# voice
Document desktop speech and agent dispatch in this area.

[Folder index](README.md)

## Contents

- [`voice.cjs`](voice.cjs) — Device commands, Whisper transcription and Kiro, Claude and Codex dispatch.
- [`whisper-model.cjs`](whisper-model.cjs) — Download, progress and integrity verification for large-v3.

## How it fits together

The ESP offers a capture, the bridge accepts it, and audio is transcribed locally. The selected agent is pinned for the recording. Verify routing and completion with simulated agents before live tests.

## Runtime behavior

- Wake-word captures are routed to device commands. Button-held captures are
  routed to the agent handler based on the session ID.
- Automatic selection prefers the latest recognized agent to request approval.
  With no recent match, the first available configured agent is used. A choice
  in the User App can override automatic selection.
- The Kiro IDE receives prompts through its companion extension, ACP editors through the proxy. Claude Code and Codex receive a text prompt through stdin
  after local Whisper transcription. The app uses its own working directories,
  so this workflow does not resume a chat already open in an agent client.
- The model and runtime are discovered separately from the desktop EXE.
  The Python bridge has its own standalone Kiro and Codex voice workflows.

See the [firmware voice task](https://github.com/Tobias-Oberpaul/ai-companion/blob/codex/project-structure/firmware/main/voice-documentation.md)
and [standalone voice workflow](../../../tools/companion/voice-documentation.md).

The Agents page shows the current recipient and phase. A second
press during transcription or agent processing signals that the existing prompt
is still in progress. Without an explicit selection or recent approval, the app
prefers Codex, then Claude Code, then Kiro. One-shot Codex and Claude CLI calls
time out after 90 seconds, separately from local transcription.

The User App disables agent voice dispatch until a direct chat connection is
available. The standalone CLI handlers described above are not wired into the
desktop bridge. Local device voice commands still use their own handler.

## Codex chat delivery

Set AIC_CODEX_APP_SERVER_URL in the User App's environment to the loopback
WebSocket endpoint of the same Codex App Server that owns the open chats.
The User App does not launch a server. It selects the most recently updated
loaded interactive desktop thread, pins its ID on button press and checks that
it is still loaded before sending the Whisper transcript on release. A
turn/start acknowledgment with a turn ID signals acceptance. Without a shared
endpoint, the User App displays no connected chat.

## Kiro IDE chat delivery

The app installs the AI Companion Voice extension into the Kiro IDE. Each open Kiro window
then appears as a target under its workspace name. The transcript goes into that window's
current chat session through Kiro's own chat command and shows up in the history like a
typed message. You can keep typing in the same chat. See
[kiro-ide-chat-voice](kiro-ide-chat-voice-documentation.md) for discovery, security and
installation.

## Kiro ACP chat delivery

For ACP-compatible editors other than the Kiro IDE, configure the editor to launch
`node /path/to/kiro-acp-proxy.mjs /path/to/kiro-cli` as its agent command.
Give the editor process and the User App the same `AIC_KIRO_ACP_PORT` and
`AIC_KIRO_ACP_TOKEN` (use a randomly generated secret with at least 24
characters). The proxy binds to IPv4 loopback. A text prompt sent from the
editor identifies the live session. Companion observes this session, pins its
ID at button press and sends the transcript on release. The receipt is returned
after Kiro completes the prompt with `end_turn`.

Rendering an injected
user message depends on the external editor. Each successful editor prompt makes
its session selectable. Configure multiple proxy instances with distinct ports
and give the User App a comma-separated AIC_KIRO_ACP_PORTS value.

### Windows and macOS

Use the ACP proxy at `tools/companion/kiro-acp-proxy.mjs` in your App checkout.
Configure the editor with the absolute Node executable as the command and pass
the absolute proxy path and Kiro CLI path as separate arguments. This also works
for paths with spaces. Use Node 22 or later.

Launch Companion and the editor with the same proxy port and token in their
environment. When launching an app directly, pass those variables to its
executable. A normal Finder, Explorer or login launch does not necessarily
inherit variables set only in a terminal.

## Shared ESP push-to-talk

`ChatVoice` in `voice.cjs` owns the ESP recording, the selected chat ID,
Whisper transcription and the device feedback. The Codex and Kiro adapters
publish their live targets and submit text to the pinned ID. A changed target
during recording never redirects that recording. The same flow runs on macOS
and Windows.

## Codex chat detection

The Codex `UserPromptSubmit` hook runs `hook.py --agent codex --event prompt`.
It forwards the session ID, working state and optional prompt digest for
latency measurement. An already-running bridge receives Codex detection
even while the ESP is offline. Push-to-talk uses the supported local Codex
queue or verifies the exact loaded session on an explicitly shared server.
A notification from another chat cannot redirect an existing recording.
The Codex hook must be installed for this workflow.

## Local Codex queue

When the same local Codex installation supports `codex queue`, Companion can
use the session UUID reported by the hook without a WebSocket setting.
It reports acceptance after the CLI confirms queueing. This is separate from
the start or completion of the queued turn. An explicitly configured shared
App Server continues to use its original direct delivery path.

### Physical Codex test on Windows

1. Confirm the ESP is connected and the Voice page shows Codex as the target.
2. Register `UserPromptSubmit` and `Stop` in the Codex user hooks configuration.
   Run the documented `hook.py` with `--agent codex --event prompt` and
   `--agent codex --event stop` respectively. Review and trust both in Codex
   through `/hooks`, then send a normal message to register the current chat.
3. Hold the ESP middle button, say a short, recognizable test prompt, then
   release. The Companion status should show recording, transcription and
   agent acceptance. Verify that the exact transcribed prompt appears in the
   original chat and that the agent replies there.
4. To check completion feedback, finish a turn with the trusted Stop hook and
   verify the ESP receives its visual or audio feedback. This is separate
   from the queue acceptance signal for a voice prompt.

## Push-to-talk latency and feedback

The packaged app can run the shipped Whisper CLI and server without the
development checkout. Valid explicit runtime and model overrides still take
precedence, including the local CUDA build. If the model is missing, the
Voice page can download the full multilingual large-v3 model (3.1 GB) from a
pinned version. The host checks its byte count and SHA-256 before making it
available to the bridge. The model stays in the user app-data folder
`ai-companion/models/` across app updates. Audio is transcribed locally.

The desktop bridge starts the agent Whisper server in the background when a
compatible whisper-server is available next to whisper-cli. It reuses the
configured model across recordings and falls back to whisper-cli when startup
fails. The app log records transcription and adapter delivery times without
including transcript content. After release the bridge sends the existing
device working signal every second until the adapter responds.

## Speech latency measurements

The Voice page keeps the last ten released recordings for the current app run.
It measures PCM duration, local Whisper time, adapter handoff time and total
time from the arrival of the ESP release message until the handoff settles.
A Codex UserPromptSubmit hook with a matching session ID and prompt digest can
provide a separate Codex ingress measurement. Some queue paths may not invoke
the hook or provide the matching prompt. The manual marker estimates when the
message became visible in the chat and includes the observer reaction time.
No audio, prompt text or digest is exposed in the measurement history.

### Windows CUDA benchmark

On the RTX 3060 Ti, the official whisper.cpp v1.8.7 CUDA 12.4 Windows x64
build and the existing CPU build transcribed the same 4.45-second synthetic
German clip with the unchanged large-v3 model. The CPU request took 27.53 s.
CUDA took 15.20 s for the first inference after loading and 0.39 s on each of
two subsequent requests. All four transcripts matched the source sentence.
This compares the installed builds and one clip. Real ESP recordings still
need their own latency and accuracy checks.

The Windows setup provisions the CPU runtime. For CUDA testing, set the
`whisperCli` override to the CUDA build. Clearing the override restores runtime
discovery. The app can reuse the downloaded large-v3 model.

The Windows agent voice path now automatically primes a detected CUDA runtime
at startup using three seconds of generated silence. The result is discarded
inside the local Whisper runtime. The Voice page displays preparation while it
runs. A prompt recorded immediately after launch waits for startup to settle.
The preparation request has a 45-second timeout. CPU and macOS paths use
their existing startup behavior.

The capture window starts when the bridge receives the ESP capture offer,
rather than at the physical button press. Queue acceptance and appearance
in the desktop transcript can be several seconds apart. On a Windows live
run on 2026-12-02 the bridge confirmed acceptance in 0.918 s after release.
The corresponding user message was recorded by Codex 9.359 s after release.
The transcript timestamp is a server-side observation of the message, not
a measurement of the Desktop renderer.

The upstream Codex external-queue watcher checks for changes every 10 seconds.
This is consistent with the measured 8.44 s between queue acceptance and
the transcript entry, although one sample does not isolate the poll from
other Codex work. A read-only probe through codex app-server proxy did not
reach the running Windows server on this machine (socket error 10050).
Direct turn/start on the server that owns the thread remains the way to
avoid external queue polling if that server becomes reachable.

Source: [Codex queue watcher](https://github.com/openai/codex/blob/main/codex-rs/ext/queue/src/service.rs)

## Hook-free local Codex Desktop target selection

When using the local Codex queue, the desktop adapter reads the Codex state
and thread-history databases under CODEX_HOME or ~/.codex about every 1.5 s.
The SQLite query is read-only and selects session IDs, titles and their latest
user-message timestamps. It excludes archived and internal agent sessions.
Chat text is not queried. The bridge checks again on each ESP capture offer
and pins that ID for the recording. Switching windows alone does not count
as activity. Send a message in the new chat before starting an ESP recording.
The database schema is internal to Codex. If it is unavailable or
incompatible, this path reports no target. The optional shared App Server
path still uses the hook for exact session selection. Local hooks remain
optional for status notifications and latency correlation.

The adapter checks for the Codex executable and `codex queue` every 15 seconds,
including after a failed startup probe. The app log records transitions in
queue availability without logging chat contents.

Queue acceptance is a handoff. While the device is connected, the bridge
checks read-only turn metadata once per second for the selected local Codex
chat, including turns started at the keyboard. The newest top-level turn
must be in progress to show work on the ESP. The bridge renews that state
every three seconds and clears it when the selected chat stops working or
changes to an idle target. A recent completed turn with a final reply sends
the completion animation once per chat and turn ID. Status is deferred
during recording, delivery and firmware transfers. Hooks that identify a
locally monitored Codex chat defer their Stop notification to this check.
A shared server or incompatible schema can still use the Stop hook.

[`codex-chat-voice.test.cjs`](codex-chat-voice.test.cjs) covers retry, reply
selection, the working state, chat switching and notification deduplication.

[AG-02–AG-10](https://github.com/Tobias-Oberpaul/ai-companion/blob/codex/project-structure/docs/requirements/agents.md#ag-02) govern voice routing, chat delivery and latency.

## Temporary GPU handoff

Whisper can unload temporarily for Storyteller without changing the saved voice configuration. See [voice GPU resources](voice-resources-documentation.md) for the loopback lease protocol, busy protection, restoration and verification, implementing central requirement [AG-12](https://github.com/Tobias-Oberpaul/ai-companion/blob/codex/project-structure/docs/requirements/agents.md#ag-12).
