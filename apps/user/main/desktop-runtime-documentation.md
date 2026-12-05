# Electron lifecycle and IPC

[Folder index](README.md)

## Contents

- [`main.cjs`](main.cjs) — Window, tray, IPC, bridge lifecycle and autostart.
- [`preload.cjs`](preload.cjs) — Renderer-facing IPC API.
- [`config.cjs`](config.cjs) — App settings and automatic executable discovery.
- [`startup.cjs`](startup.cjs) — Per-user launcher and login registration.
- [`kit-launcher.cjs`](kit-launcher.cjs) — Windows shortcuts and the macOS starter and LaunchAgent for the app from a Git checkout.
- [`releases.cjs`](releases.cjs) — Stable update feed, platform selection and OTA download verification.
- [`releases.test.cjs`](releases.test.cjs) — Feed, compatibility and integrity regression tests.
- [`portable-update.cjs`](portable-update.cjs) and [`update-portable.ps1`](update-portable.ps1) — Stage a verified Windows launcher and replace it after the active process exits.
- [`portable-update.test.cjs`](portable-update.test.cjs) — Staging and disposal without restarting the app.

## How it fits together

The app's window and tray use English independent of the system language.

Keep renderer access mediated by preload. On first start, the packaged Windows
portable app copies its launcher to `%LOCALAPPDATA%/AI Companion/AI-Companion-Portable.exe`
and registers a per-user Startup shortcut to that copy. After confirmation,
the app verifies and stages the downloaded update beside the current
launcher and beside the permanent copy if present. The restart dialog can be
deferred. Only **Restart now** starts the Windows helper, which waits for
shutdown, replaces both copies and launches the updated app. A normal quit
discards the staged download. Failed replacements restore saved launchers
where possible.

On macOS, the packaged app registers itself as a login item when started from
`~/Applications` or `/Applications`. Start the app from its permanent location
after copying it from the download. If macOS requires approval, the App page
points to Login Items in System Settings. Login registration is attempted once
per user profile and the app respects later manual choices. Development and
smoke runs do not register automatically.

App shortcuts for a Git checkout supply `--source-kit` and launch the installed Electron
dependency with the checkout path. The login toggle manages only
its own per-user registration. The packaged app uses its existing registration.
Setup creates the `AI Companion App` starter and carries over any existing
autostart setting. On macOS it keeps the LaunchAgent identifier so the
renamed starter continues to use the same registration.

The bridge reconnects through its existing Bluetooth-first transport. The
operating system's Bluetooth device picker does not start this app or manage
the app download.
