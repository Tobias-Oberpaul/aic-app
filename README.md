# AI Companion App

The desktop app for Windows x64 and macOS on Intel or Apple Silicon.

## Setup

Install Git and Node.js 24 LTS. On macOS, the local Whisper build also needs
CMake and the Xcode Command Line Tools. On Windows, Whisper may need the
Microsoft Visual C++ Redistributable for x64.

```sh
git clone https://github.com/Tobias-Oberpaul/aic-app.git
cd aic-app
npm run app:setup
npm run app:launch
```

Setup installs the dependencies, builds the interface, provisions the local
Whisper runtime and creates the **AI Companion App** starter. Find it on the
Windows desktop or in your **Applications** folder on macOS.

Connect the Companion over Bluetooth or USB. For voice prompts, download the
large-v3 model in the App. The one-time download is about 3.1 GB. Transcription
runs locally. To try the interface and connection first, run
`npm run app:setup -- --skip-whisper`. Run the full setup later to add Whisper.

## Autostart and updates

Enable **Start at login** in Settings or run `npm run app:setup -- --autostart`.
The bridge starts in the background when you sign in. Use the starter to show
the App. If you previously used the portable Windows release, turn off its
autostart to avoid launching both versions.

The App checks the public `main` branch and the stable firmware feed at startup,
every 30 minutes while running, and when you choose **Settings → Updates → Check for updates**.
The settings show the installed App version and Git revision.

When an App update is available, quit the App from the tray or menu bar. Run the
commands in the existing `aic-app` checkout, one at a time. Stop if a command fails.

```sh
git pull --ff-only
npm run app:setup
npm run app:launch
```

Setup preserves the user settings and downloaded model. Repeat setup if you
move the checkout. For a firmware offer, choose **Update** and confirm the device
restart. Keep the Companion connected throughout the transfer.

## Development

- [Development navigation](aic-app-documentation.md)
- [Product Assistant for contributors](product-assistant-documentation.md)
- [Desktop source and device profile](apps/user/README.md)
- [Agent hooks and local bridge tools](tools/companion/README.md)
- [Windows and macOS CI](.github/workflows/README.md)
- [Firmware and Creator sources](https://github.com/Tobias-Oberpaul/ai-companion)
