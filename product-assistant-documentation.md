# Product Assistant
Project-local skills for requirements, implementation documentation, and decision records.

The skills come from [Product Assistant](https://github.com/Tobias-Oberpaul/product-assistant/tree/fc1247e72fcfc54e856dd0a7ffaaf3619df31f9a).
Each checkout includes the complete upstream skill directories at the same revision
under `.agents/skills/` for Codex, `.claude/skills/` for Claude Code, and
`.kiro/skills/` for Kiro. These copies work in Windows and macOS checkouts.
They are versioned with the project and updated deliberately together. The
[upstream installation guide](https://github.com/Tobias-Oberpaul/product-assistant/blob/fc1247e72fcfc54e856dd0a7ffaaf3619df31f9a/INSTALLATION.md)
covers discovery and Kiro custom agents.

- [Product requirements](.agents/skills/product-requirements/SKILL.md) keeps intended behavior in the [central AIC requirements](https://github.com/Tobias-Oberpaul/ai-companion/blob/codex/project-structure/docs/requirements-documentation.md) with stable IDs across all three repos.
- [Resource-bound documentation](.agents/skills/resource-bound-documentation/SKILL.md) maintains the [local source index](apps/user/README.md) and related functional documentation.
- [Decision records](.agents/skills/decision-records/SKILL.md) preserves consequential alternatives and evidence beside the owning document.

The central requirements are in the access-controlled development repository.
Contributors without access use the confirmed requirements provided with their task.

## Navigate and validate

Start at the [repository navigation](aic-app-documentation.md).
Each source directory has a local index and each file group has its own document.
Existing cross-resource explanations remain as topics under the owning directory.
The Git checkout determines the source scope. Ignored builds, dependencies, models,
and hidden tooling directories are outside the generator's inventory. The website
checkout also excludes the bundled preview assets named in `.documentation.json`.

```sh
npm run --silent docs:finish
```

The [documentation helpers](scripts/scripts-documentation.md)
run indexing and structural validation. They do not measure feature acceptance.
Add a topic to `.documentation.json` only if it covers several groups or contains
engineering guidance without a same-named implementation file.
