# bridge
Document desktop bridge and device transports in this area.

[Folder index](README.md)

The `/v1/health` response passes on battery telemetry from the device's
`pong` and clears it when a later response provides no reading.

## Contents

- [`bridge.cjs`](bridge.cjs) — Loopback HTTP API, protocol routing and connection lifecycle.
- `bridge.test.cjs` — USB-first discovery, verified hotplug handoff, Bluetooth fallback and interruption guards.
- [`client.cjs`](client.cjs) — Loopback HTTP client.
- [`transports.cjs`](transports.cjs) — Serial and BLE byte streams (BLE also writes update data).
- [`firmware-update.cjs`](firmware-update.cjs) — Firmware update without a cable (`POST /v1/firmware`), see [firmware OTA](https://github.com/Tobias-Oberpaul/ai-companion/blob/main/firmware/main/ota-documentation.md).
- [`firmware-update.test.cjs`](firmware-update.test.cjs) — Transfer pacing and transport regression tests.

## How it fits together

The firmware and both host bridges exchange @AIC JSON lines. Check health and settings through the loopback API, then test a real Bluetooth bond when transport code changes.

On Windows the desktop scan matches the Companion service UUID or advertised
name. The GATT service, both characteristics, and AIC1 identity must still
verify before the bridge can ping the device. Windows first reads the secured
characteristic using the existing bond. It requests pairing only if the read
returns a GATT access or protocol error. macOS still filters by service UUID
and lets the secured read trigger system pairing.

The bridge starts discovery immediately on launch, resume and transport loss.
In the app log, `Bluetooth timings` records discovery, GATT setup, the secured
read and notification subscription. The subsequent `companion connected` line
means the firmware answered its first ping. The health endpoint can reuse a
pong received in the previous 1.5 seconds, then pings again for fresh status.

Stopping or restarting the bridge while Bluetooth discovery is pending prevents
the old instance from claiming the device when discovery completes.

The bridge sends `agent_activity` for the working state of the selected
local Codex chat and `status: done` when a reply completes. See
[desktop speech and dispatch](voice-documentation.md).

Voice: the bridge answers each capture offer with `"codec":"ima"` and decodes `adpcm` lines to PCM ([adpcm.cjs](adpcm.cjs), tests in `adpcm.test.cjs`) before the voice handlers see them. Firmware before 0.1.4 ignores the field and keeps sending PCM.

`/v1/pair` (POST) opens pairing on the Companion for another computer while this one stays connected (firmware 0.1.4+). `chat_target` includes `age`, the ms since the target chat was last used, so the Companion can send push-to-talk to the computer used most recently.

The bridge sends `hello` with this computer's name. The pong's `hosts` list (name, `self`, `voice`, `chats`) appears as `hosts` in `/v1/health`.

## Speech GPU resource API

The built-in bridge exposes the versioned `/v1/voice/gpu` status and renewable acquisition/renewal/release routes. These operate independently of device transport pause. See [voice GPU resources](voice-resources-documentation.md) for the protocol and validation.

The desktop app always connects automatically: USB first, then Bluetooth. While using Bluetooth, the bridge checks for USB and probes a candidate with the Companion ping protocol before closing the live link. Failed candidates are ignored for 60 seconds; serial discovery/open failures retain Bluetooth fallback. Pending approvals (local waiters or firmware pending count), OTA, voice capture and speech processing defer handoff, including actions starting during the probe. Stop/disconnect closes an outstanding probe. Unplugging USB resumes normal discovery. Internal explicit transport modes remain available to bridge tooling, but the app config normalizes old single-transport preferences to auto. Real USB/Bluetooth hotplug on hardware still needs a device check.
