# device
Document device controls in Settings in this area.

[Folder index](README.md)

## Contents

- [`device.jsx`](device.jsx) — Automatic connection status, pairing help, appearance, audio, battery rest time and device reset.
- [`battery.jsx`](battery.jsx) — Battery charge in Overview and Connection and a low-charge warning throughout the app.
- [`firmware.jsx`](firmware.jsx) — Compatible GitHub Release offers and firmware installation confirmation in Updates.

## How it fits together

Device settings are mirrored from the firmware. Changes go through IPC and the bridge settings API.
Connection always explains USB-first automatic selection and shows the active transport without fetching app configuration on mount. This avoids inserting a late transport selector. Bluetooth pairing help is available when no verified Bluetooth link is active. Hardware information and reset are
under About and log. Firmware installation is offered through compatible GitHub Releases in Updates.
Battery telemetry is read-only and follows the connected device's bridge health.
The firmware confirmation explains paced Bluetooth updates and offers USB
as an option for simultaneous Bluetooth audio.

The Battery group sets `rest`, the minutes asleep on battery before the display turns off (1–30, whole minutes). It is hidden when the firmware does not report `rest`. See [DEV-06](https://github.com/Tobias-Oberpaul/ai-companion/blob/main/docs/requirements/device.md#dev-06).

Connections page (`agents.jsx`, `ConnectionsPage`): the Companion link (`ConnectionGroup`), the connected devices as tiles (`DevicesGroup`: one tile per computer from the pong's `hosts`, firmware 0.1.4+, otherwise only this computer; a dashed tile opens pairing for another computer for 90 s) and the agents. The battery level moved to Settings → Battery.
