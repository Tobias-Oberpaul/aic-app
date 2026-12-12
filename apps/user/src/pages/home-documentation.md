# home
Document desktop overview in this area.

[Folder index](README.md)

## Contents

- [`home.jsx`](home.jsx) — Connection and device overview.

## How it fits together

The disconnected overview takes its hint from the desktop bridge's reported
transport mode. External bridges that don't report a mode get a general
waiting message. The connection shortcut opens Settings at Connection. The connected view
shows transport, battery when reported, current chat and quick controls.
The app always reports automatic USB-first mode; Bluetooth and USB hints remain compatible with external bridges. Check connected USB, connected Bluetooth and disconnected automatic states.
