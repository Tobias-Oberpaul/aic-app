# updates
Shows independent App and firmware update results.

- `updates.jsx` — Shows the running build, an App update button and stable firmware status.

The same action starts both checks without conflating their results. The app
uses installAppUpdate over trusted IPC for staged checkout upgrades and the firmware dialog for OTA. Progress disables duplicate updates and Check for updates. Preparation errors keep the app open and allow retry; recovery errors from a restarted app remain visible. No shell commands appear in the renderer.

Related documentation [app](app-documentation.md).

[Local navigation](pages-documentation.md)
