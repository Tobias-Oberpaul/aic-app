# SKILL
Define a single workflow from exploration findings to scoped decisions without mandatory history reads.

`SKILL.md` controls when to preserve material rationale, how to label status and evidence, and which context an agent reads for a given question. It distinguishes an accepted decision from an exploration direction and keeps summaries local.

The capability uses the same records and reading rules in Codex, Claude Code, and Kiro. Optional display metadata and native invocation syntax are setup details, as required by [REQ-COMPAT-001](../requirements/skill-contracts.md#req-compat-001).

Its lifecycle and claim-prefix meanings implement [REQ-CONTEXT-002](../requirements/skill-contracts.md#req-context-002). Keep the core meanings self-contained and aligned with the [shared convention](../context-statuses.md), including exact status display in local summaries and no inference of truth from acceptance.

Keep the [format guidance](references/format-documentation.md) aligned with [REQ-DECISIONS-001](../requirements/skill-contracts.md#req-decisions-001) and [REQ-ROUTING-001](../requirements/skill-contracts.md#req-routing-001). The skill creates no additional finish process or automatic sharing between branches.
