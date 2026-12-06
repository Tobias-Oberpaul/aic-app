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

The AIC repositories use their existing README indexes and functional documentation.
The upstream index generator and `docs:finish` target a different tree layout.
Use the normal checks for the area being changed. For requirements, the existing
implementation status and evidence summarize delivery separately from product intent.
