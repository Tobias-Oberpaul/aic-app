# hooks
Document desktop agent hook setup in this area.

[Folder index](README.md)

## Contents

- [`hooks.cjs`](hooks.cjs) — Installation, removal and status of desktop-managed hooks and policy.

## How it fits together

The desktop install path is for Kiro hooks. Codex project hooks are registered separately under .codex. See docs/AGENT-BRIDGE.md.

The Codex Stop hook includes its session ID when available. The Desktop bridge
can suppress duplicate completion signals when it monitors that session itself.

The desktop build bundles `hook.py` and the default policy in its app archive.
Setup copies the script into the user's app-data directory, where it stays
available after closing the App. On Windows the installer checks
the active ESP-IDF environment, Python on PATH, the Python launcher and the
standard Espressif installation path. On macOS it checks Python on PATH and
the usual Homebrew locations. Each generated hook uses the detected absolute
Python 3 executable.
