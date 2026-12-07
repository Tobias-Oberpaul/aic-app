# kit-launcher
Manages Windows shortcuts and the macOS starter and LaunchAgent. Setup preserves the existing login preference.

- `kit-launcher.cjs` — Manages Windows shortcuts and the macOS starter and LaunchAgent. Setup preserves the existing login preference.
- `kit-launcher.test.cjs` — Checks Windows and macOS launcher and autostart migration.

Related documentation [desktop runtime](desktop-runtime-documentation.md).

[Local navigation](main-documentation.md)

Running setup refreshes an existing launcher with the [native Companion mark](../../../packages/brand/kit-documentation.md). The launcher uses the high-contrast static variant for arbitrary desktop backgrounds.
