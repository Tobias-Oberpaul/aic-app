# Standalone Python bridge

[Folder index](README.md)

The health endpoint forwards battery telemetry from the device when available.

## Contents

- [`bridge.py`](bridge.py) — Loopback API and USB or BLE device management.
- [`bluetooth_stream.py`](bluetooth_stream.py) — Bleak byte-stream adapter.
- [`voice_monitor.html`](voice_monitor.html) — Local voice monitor UI.
- [`voice_history.py`](voice_history.py) — Voice history and diagnostic recordings.

## How it fits together

The Python bridge is useful for device diagnostics and standalone runs. Verify pairing and HTTP behavior after transport changes.
