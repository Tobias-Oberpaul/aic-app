# voice-resources
Temporarily release local Whisper models for an external GPU producer.

## Resources

- `voice-resources.cjs` manages renewable, overlapping leases.
- `voice-resources.test.cjs` verifies lifecycle, busy refusal, process exit, expiration, and the HTTP contract.
- `voice.cjs` unloads a Whisper server, blocks transcription and CLI fallback while paused, and restores a previously started service.
- `bridge.cjs` serves the machine-local protocol and reports its paused state in health.

The confirmed behavior is [AG-12](https://github.com/Tobias-Oberpaul/ai-companion/blob/codex/project-structure/docs/requirements/agents.md#ag-12). Storyteller consumes the protocol around its owned GPU worker; application settings and chat selection are preserved.

## Protocol and lifecycle

`GET http://127.0.0.1:8765/v1/voice/gpu` returns protocol version 1, the bridge instance ID, paused state, and lease count. JSON POSTs to `/acquire`, `/renew`, and `/release` under that path manage a temporary lease. Acquire accepts `reason` and `ttlMs`; renew and release require the returned `lease` and `instance`. The default lifetime is 45 seconds, bounded to 10â€“120 seconds. Browser-origin control requests are rejected. Like the existing bridge API, the endpoint binds only to IPv4 loopback; lease tokens are ephemeral and are not logged.

The first acquisition refuses active capture or transcription, blocks new voice offers, stops every configured Whisper server, and waits for process exit. Only then can a producer start. Further producers share the pause. The final release or expiration restores previously started services. An unstarted or terminally closed service is not started. A bridge restart invalidates old leases and respects the new app state. Normal application shutdown closes the manager without resurrecting its services.

The Agents page explains the temporary pause. While paused, voice transcription cannot fall back to whisper-cli and reclaim GPU memory. Speech settings, Bluetooth configuration and chat targets are not changed.

## Verification

Eight resource/lifecycle/HTTP tests pass, together with the existing desktop tests (26 Node tests total). The app builds on Windows. A live RTX 3060 Ti test increased free VRAM from 2503 to 6134 MiB while a controlled worker ran, then returned to 2505 MiB after automatic Whisper restoration. Storyteller also tests worker failure, cancellation, lost lease and Windows job-owned termination. Actual macOS resource handoff and a physical dictation after restoration remain unverified.
