# Unified settings page

[Folder index](README.md)

[`updates.jsx`](updates.jsx) checks desktop and firmware updates together and
shows each applicable offer in Settings. Update app prepares and checks a new source checkout before an automatic restart; no terminal instructions are shown. The firmware confirmation handles compatible GitHub Release OTA transfers in the same section.

## Contents

- [`app-page.jsx`](app-page.jsx) — Settings layout, section shortcuts, language, app theme, autostart and diagnostics.
- [`device.jsx`](device.jsx) — Companion connection, appearance, sound and reset. See [device controls](device-documentation.md).

## How it fits together

Test startup toggling on Windows and macOS independently because the platform registration differs.
The switch reports OS registration and displays a separate message if macOS
requires approval. See [Electron lifecycle and IPC](../../main/desktop-runtime-documentation.md).
