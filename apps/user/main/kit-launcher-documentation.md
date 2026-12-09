# kit-launcher
Manages Windows shortcuts and the macOS app bundle and LaunchAgent. Setup preserves the existing login preference.
- `kit-launcher.cjs` — Manages Windows shortcuts and the macOS app bundle and LaunchAgent. Setup preserves the existing login preference.
- `kit-launcher.test.cjs` — Checks Windows and macOS launcher and autostart migration.
Related documentation [desktop runtime](desktop-runtime-documentation.md).
[Local navigation](main-documentation.md)
Running setup refreshes the launcher with the [native Companion mark](../../../packages/brand/kit-documentation.md).

## macOS app bundle
macOS takes the Dock name and the Bluetooth, microphone and automation permissions from the app bundle that runs. A starter script that executes `node_modules/electron` would show up as "Electron". Setup therefore builds `~/Applications/AI Companion App.app` as a copy of `Electron.app`: an APFS clone where possible, otherwise a plain copy.
- The bundle property list gets the name, the identifier `dev.ai-companion.kit.app`, the version from `apps/user/package.json`, `kit.icns` and the usage texts.
- The folder Contents/Resources/app holds only a `package.json` and a `main.cjs` that requires `apps/user/main/main.cjs` from the checkout. Code changes in the checkout take effect without rerunning setup.
- The bundle is re-signed ad hoc after the change. Rerun setup after an Electron update so the copy matches the native modules.
- `program()` returns the bundle's executable once it exists. The LaunchAgent and `npm run app:launch` use it.

A new bundle identity asks again for Bluetooth and microphone access. Moving the checkout breaks the bundle until setup runs again.
