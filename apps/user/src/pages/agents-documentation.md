# agents
Connections page: the Companion link, connected computers and the agents (voice targets, approvals, Kiro setup).

[Folder index](README.md)

## Contents

- [`agents.jsx`](agents.jsx) — Agent status, approvals and optional Kiro approval setup.
- [`voice.jsx`](voice.jsx) — Shared chat routing and speech controls. See [voice controls](voice-documentation.md).

## How it fits together

Validate hook installation on a development profile and confirm the normal agent prompt still appears if no device decision is available.

Kiro approvals has its own visible group with purpose, setup action and integration state. It is separate from the voice-chat connection. Python is only mentioned when required for setup; raw hook details are not primary status. Once installed, Advanced approval rules contains scope, timeout and regex editing. Initial status loading and errors keep the group visible.
