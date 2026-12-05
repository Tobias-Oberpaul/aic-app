# Desktop app build

[Folder index](README.md)

- [`package.json`](package.json) and [lockfile](package-lock.json) pin Electron and native dependencies.
- [`build.mjs`](build.mjs) bundles the renderer, shared UI and theme with esbuild and Tailwind.
- [`device-profile.json`](device-profile.json) is a snapshot of the firmware settings, colors and identities. Copy the file from a firmware release or regenerate it with `npm run firmware:profile` in [ai-companion](https://github.com/Tobias-Oberpaul/ai-companion). Its schema is versioned independently of the App.
- [`provision-whisper.cjs`](provision-whisper.cjs) verifies and provisions whisper.cpp for setup. Windows x64 uses the upstream CPU build. macOS builds for Intel or Apple Silicon with Metal support. The model is downloaded separately in the App.
- [`index.html`](index.html) and [`theme.js`](theme.js) load the renderer and its theme.
- [`tailwind.config.cjs`](tailwind.config.cjs) configures CSS source scanning.

Use [App setup](../../README.md) from the root of this checkout. During development,
`npm --prefix apps/user run build` rebuilds the renderer.
