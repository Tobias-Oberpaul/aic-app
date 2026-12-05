# Standalone speech processing

[Folder index](README.md)

## Contents

- [`voice_host.py`](voice_host.py) — Audio segmentation, transcription and command parsing.
- [`voice_vosk.py`](voice_vosk.py) — German command grammar.
- [`kiro_voice.py`](kiro_voice.py) — Local Whisper and Kiro ACP.
- [`codex_voice.py`](codex_voice.py) — Roh-Audio to Codex Realtime.

## How it fits together

Model files and recordings stay in the local ignored directory. Device commands and agent prompts use different capture sessions.
