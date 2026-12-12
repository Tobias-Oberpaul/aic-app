# source-update
Stage and apply source-checkout App updates with automatic restart and recovery.

- `source-update.cjs` — Dedicated Node worker, Git guards, dependency staging, runtime swap, restart and failure recovery.
- `source-update.test.cjs` — Isolated real Git repositories verify fast-forward installation, local-work protection, preparation failures and rollback; runtime installation and launch are simulated.

The main process chooses the checkout; IPC accepts no commands or paths. The worker snapshots itself under ignored .aic-update/ so it survives source replacement. It fetches public aic-app/main, accepts only a clean main checkout with an ancestor revision, clones a temporary stage on the same filesystem and installs/builds there. npm receives an explicit stage prefix and sanitized inherited lifecycle/prefix variables; running dependencies are untouched during preparation. The staged Electron executable must exist and be accessible before the app can close. Node and npm discovery supports source launch environments and standard Finder/Explorer locations.

After preparation, main rechecks live activity. The worker waits for the old Electron process to exit before fast-forwarding and swapping root dependencies, desktop dependencies and renderer output. Transient Windows file locks are retried. Launchers and the existing login preference are refreshed before restarting. Settings and Whisper downloads outside those moved paths are preserved. Failed installation restores only transaction-owned directories and uses Git reset --keep to restore the prior revision without discarding user edits. Recovery reopens the prior app and exposes the error once; full errors remain in the ignored update log. If recovery cannot launch the app, a native message points to that log. A successful process spawn is checked, but a later crash in a new app version is outside this rollback boundary.

Closing the app during preparation cancels application of the prepared update. No terminal window is required. Validate real Electron replacement and restart on Windows and macOS separately; the isolated tests do not replace a real platform restart check.
