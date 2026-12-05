# Desktop app build and packaging

[Folder index](README.md)

## Contents

- [`package.json`](package.json) — Electron runtime, build scripts and platform packager options.
- [`package-lock.json`](package-lock.json) — Frozen Electron and native dependency tree.
- [`build.mjs`](build.mjs) — Renderer build and firmware settings schema.
- [`pack-whisper.cjs`](pack-whisper.cjs) — Electron packaging hook for the native Whisper runtime.
- [`index.html`](index.html) — Desktop renderer entry.
- [`theme.js`](theme.js) — Theme bootstrap.
- [`tailwind.config.cjs`](tailwind.config.cjs) — Desktop source scanning.

## How it fits together

Run npm run user in development and npm run user:export:win for the stable Windows artifact. macOS packaging uses the same source with its own bundle targets.

The packaging hook adds whisper.cpp v1.8.7 CLI, server and its license to
`resources/whisper`. Windows x64 uses the verified upstream CPU build. macOS
builds the matching architecture from verified source with Metal support.
The macOS build machine needs CMake and the Apple command-line build tools.
The build cache lives under `tools/companion/.local/`. The model is downloaded
in the app on demand and is stored separately from the executable.

The upstream Windows binaries depend on Microsoft Visual C++ runtime DLLs.
The portable build was tested on the development PC. A clean Windows machine
without those libraries is still part of release acceptance.
[Microsoft on Visual C++ deployment](https://learn.microsoft.com/en-us/cpp/windows/choosing-a-deployment-method)

## Public distribution

The public Windows and macOS path is the [AI Companion App](../../tools/companion-kit-documentation.md).
The app starts the source renderer using the Electron dependency from the
checkout, without publishing an EXE or DMG. Binary build entry points remain
available for internal development.

For an internal Windows test, build the matching ESP image first and run
`dist:portable` with `AIC_BUNDLE_TEST_FIRMWARE=1`. The app then offers that
image without a file picker to compatible connected devices. Keep this
flag unset for public builds.

The [release process](../../docs/release-documentation.md) checks the app source archive on Windows and macOS, assembles the firmware manifest and documents
publication and end-to-end checks.

Keep app archives versioned and test the public links while signed out.
The local `exports/` path stays fixed for development, including the optional
internal portable EXE and the public source archive.

Use a public HTTPS release location. GitHub Releases can host the binaries
where anonymous users have read access to that release repository. A private
source repository can use separate public download hosting. Downloadable
packages and their installation path must work from the exported tree.
Verify the app on a clean Windows and macOS machine before linking the release.
The app provisions the Whisper runtime and offers the model in the UI.

[GitHub Releases documentation](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases)
