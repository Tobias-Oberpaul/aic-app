# Agent hooks and policy

[Folder index](README.md)

## Contents

- [`hook.py`](hook.py) — Agent event adapter and bridge client.
- [`policy.json`](policy.json) — Hook approval policy defaults.

## How it fits together

Check which agent installs which hook and verify behavior with the bridge unreachable.
Codex completion events carry the session ID when the hook payload supplies it.
The desktop bridge can use it to avoid repeating a locally monitored reply.
