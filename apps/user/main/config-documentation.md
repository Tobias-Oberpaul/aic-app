# config
Manages settings and executable discovery.

- `config.cjs` — Manages settings and executable discovery.

Codex discovery checks the launch environment first. On Windows, when the
CLI is absent from PATH, it looks up the signed-in user's registered Codex
package and probes the CLI inside it. This supports Explorer and login launches.
The voice adapter still verifies queue support before listing destinations.

Related documentation [desktop runtime](desktop-runtime-documentation.md).

[Local navigation](main-documentation.md)
