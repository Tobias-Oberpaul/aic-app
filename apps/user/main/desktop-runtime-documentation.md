# Electron lifecycle and IPC

[Folder index](README.md)

- [`main.cjs`](main.cjs) manages the window, tray, IPC and bridge lifecycle.
- [`preload.cjs`](preload.cjs) exposes the renderer-facing IPC API.
- [`config.cjs`](config.cjs) manages settings and executable discovery.
- [`kit-launcher.cjs`](kit-launcher.cjs) manages Windows shortcuts and the macOS starter and LaunchAgent. Setup preserves the existing login preference.
- [`releases.cjs`](releases.cjs) checks the stable firmware feed and verifies OTA downloads.
- [`releases.test.cjs`](releases.test.cjs) exercises feed, board compatibility and integrity checks.

The App starts from the Git checkout using the installed Electron dependency.
The bridge connects automatically with USB preferred and Bluetooth as fallback. Existing single-transport preferences migrate to automatic mode.

The Windows window and macOS Dock select the [transparent Companion raster icon](../../../packages/brand/brand-documentation.md) from Electron system appearance and refresh it when nativeTheme reports a change.
