# build
Bundles the renderer, shared UI and theme with esbuild and Tailwind.

- `build.mjs` — Bundles the renderer, shared UI and theme with esbuild and Tailwind.

The build writes `dist/build-info.json` with the checkout revision. The running
app reads it at startup for the app update comparison. Source archives build
with an empty revision and have no automatic comparison.

Related documentation [desktop](desktop-documentation.md).

[Local navigation](user-documentation.md)
