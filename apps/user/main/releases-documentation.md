# releases
Compares desktop builds with public main and verifies firmware updates.

- `releases.cjs` — Checks the App build against `aic-app/main` and verifies the stable firmware feed and OTA downloads.
- `releases.test.cjs` — Exercises App comparison, firmware feed, board compatibility and integrity checks.

The App indicator offers an update when GitHub reports that public main is ahead
of the installed build. An unknown or divergent revision gets its own status.
Firmware discovery remains independent and uses the latest stable release in
`aic`. See [REL-04](https://github.com/Tobias-Oberpaul/ai-companion/blob/main/docs/requirements/delivery.md#rel-04).

Related documentation [desktop runtime](desktop-runtime-documentation.md).

[Local navigation](main-documentation.md)
