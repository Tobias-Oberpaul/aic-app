# user
Build the desktop Companion app and provision its local speech runtime.

- `README.md` — Provides the local entry points and task routes.

<!-- resource-bound:index:start -->
## Navigation

- Parent directory [apps/](../apps-documentation.md)
- Group [build](build-documentation.md) — Bundles the renderer, shared UI and theme with esbuild and Tailwind.
- Group [device-profile](device-profile-documentation.md) — Is a snapshot of the firmware settings, colors and identities. Copy the file from a firmware release or regenerate it with npm run firmware:profile in ai-companion. Its schema is versioned independently of the App.
- Group [index](index-documentation.md) — And theme.js load the renderer and its theme.
- Group [package-lock](package-lock-documentation.md) — Pins the npm dependency graph for reproducible installs.
- Group [provision-whisper](provision-whisper-documentation.md) — Verifies and provisions whisper.cpp for setup. Windows x64 uses the upstream CPU build. macOS builds for Intel or Apple Silicon with Metal support. The model is downloaded separately in the App.
- Group [tailwind](tailwind-documentation.md) — Configures CSS source scanning.
- Group [theme](theme-documentation.md) — Load the renderer and its theme.
- Topic [desktop](desktop-documentation.md) — Desktop app build
- Directory [main/](main/main-documentation.md) — Run the host bridge, Electron lifecycle, agent adapters and firmware updates.
- Directory [src/](src/src-documentation.md) — Render the desktop UI using state and IPC supplied by Electron.
<!-- resource-bound:index:end -->
