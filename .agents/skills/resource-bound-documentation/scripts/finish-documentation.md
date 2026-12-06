# finish
Run both local documentation steps at task completion with compact output.

`finish.mjs` invokes `docs:index` and then `docs:check`. Successful subprocess output stays local; the wrapper prints one short success line. A failure stops the sequence with exit code 1 and a bounded English diagnostic. The wrapper makes no model call.

The agent invokes `docs:finish` once after a prompt with changes. The script has no change detector, start snapshot, session state, automatic correction loop, source edits, or commits. Still-correct documentation needs no cosmetic edit.

The [npm scripts](../../package.json) invoke the CLI. The [finish behavior checks](../../tests/finish-documentation.md) exercise `finish(root)` and process exits. The [integration reference](../references/format-documentation.md) explains copying it into another project. Keep command names, instructions, and consumers aligned.

Each subprocess has a 30-second limit. Diagnostics are limited to twelve lines and 2,000 characters; invoke the failing individual command if full output is needed. Use `npm test` when changing the sequence, error handling, or CLI behavior.
