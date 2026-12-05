# Desktop renderer

[Folder index](README.md)

## Contents

- [`main.jsx`](main.jsx) — React bootstrap.
- [`app.jsx`](app.jsx) — Page selection and event wiring.
- [`layout.jsx`](layout.jsx) — Navigation and shared page layout.
- [`state.js`](state.js) — Renderer bridge state.
- [`i18n.jsx`](i18n.jsx) — English desktop strings and local preferences.
- [`styles.css`](styles.css) — Desktop-specific styles.

## How it fits together

The renderer calls exposed preload APIs and receives device state from the bridge. Build before running the Electron smoke command.

The sidebar links to Overview, Agents and Settings. Settings groups controls by
task. The legacy `#voice` route opens Agents, and `#device` and `#app` open the
relevant settings sections. Update notices and settings shortcuts focus and
scroll to the relevant section. Secondary tools use the shared disclosure.
