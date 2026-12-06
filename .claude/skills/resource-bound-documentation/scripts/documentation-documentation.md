# documentation
Implement local navigation and structural checks for resource-bound documentation.

`documentation.mjs` provides `index`, `check`, and the importable `run(mode, target)` function. It groups file names before the first dot, shares directory documents with matching groups, handles assets locally, and applies the agreed exclusions. Both modes use the same structure rules.

## Contracts and limits

- `index` preflights expected documents before writing marked directory navigation. It creates no explanations. Selection hints come from line 2 of target documents, with relative Markdown links and formatting removed. Explanations outside markers are preserved; modified files use LF line endings.
- `check` reads the project and validates titles, summaries, file explanations, current navigation, and relative inline file links. Canonical file declarations are checked for deleted resources. Failures produce exit code 1 and English diagnostics.
- Symlinks are not recursively traversed and documentation must be regular files. Local links may not leave the project or traverse a symlink into another tree.
- A root index named after a simple package name can remain stable when the checkout directory is renamed, provided no directory-named root index exists. This supports repository renaming without changing the project's documentation identity.
- Factual truth, historical rationale, external URLs, anchors, and reference-style links are not proven by this checker.
- Writes begin only after successful preflight, but multiple writes are not an atomic transaction. Fix a filesystem failure and rerun the idempotent command.

## Consumers and changes

The [npm scripts](../../package.json) invoke the CLI. The [behavior checks](../../tests/documentation-documentation.md) import `run`. The [integration reference](../references/format-documentation.md) explains target-project setup. Keep these consumers aligned when changing modes, arguments, or markers.

The [finish wrapper](finish-documentation.md) invokes the same npm scripts and hides successful individual outputs. For navigation changes check summary updates, relative link context, and preservation of explanations with `npm test`. Then use `npm run --silent docs:finish` once on the repository. Selection-hint relevance remains a factual review responsibility.
