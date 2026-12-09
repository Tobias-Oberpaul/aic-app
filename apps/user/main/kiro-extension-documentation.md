# kiro-extension
Packs the AI Companion Voice extension as a VSIX and installs it into the Kiro IDE.
- `kiro-extension.cjs` — Packs the AI Companion Voice extension as a VSIX and installs it into the Kiro IDE.
- `kiro-extension.test.cjs` — Covers VSIX packing, the version check and Kiro discovery.
Related documentation [kiro-ide-chat-voice](kiro-ide-chat-voice-documentation.md) · [extension](../../../tools/companion/kiro-voice-extension/kiro-voice-extension-documentation.md).
[Local navigation](main-documentation.md)
At startup, with agent voice enabled, the app installs the extension when its version is missing from Kiro's extension list (`.kiro/extensions/extensions.json` in the home folder). A small built-in ZIP writer packs the VSIX, so no packaging tools are needed. Kiro's CLI (`out/cli.js` run by Kiro's executable in Node mode, like `bin/code`) installs it with `--force`. Kiro activates a new install in open windows without a reload. Windows paths (`%LOCALAPPDATA%\Programs\Kiro`) are untested.
