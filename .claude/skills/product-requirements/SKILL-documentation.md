# SKILL
Define how agents maintain intended product behavior without additional review or test obligations.

`SKILL.md` establishes English central requirements, stable IDs, supported sources, intentional behavior updates, and targeted local references. Existing code alone must not become binding product intent.

The workflow is host-neutral and preserves existing Claude Code or Kiro instructions when linking a shared policy. Keep [REQ-COMPAT-001](../requirements/skill-contracts.md#req-compat-001) intact; installing one capability does not require OpenAI display metadata or host-specific hooks.

Requirements use applicability states rather than a decision's acceptance or an implementation fulfillment status. Explicit entry states can override a declared collection default. Preserve [REQ-CONTEXT-002](../requirements/skill-contracts.md#req-context-002) and the [shared meanings](../context-statuses.md) without forcing repeated fields on clearly binding entries.

Exploration proposals and scoped implementation decisions do not automatically become requirements. Why questions follow relevant local summaries and records; routine maintenance reads no complete decision history. Preserve [REQ-ROUTING-001](../requirements/skill-contracts.md#req-routing-001) when changing these routes.

Keep the [format reference](references/format-documentation.md) aligned with the [requirements contract](../requirements/skill-contracts.md#req-requirements-001). Preserve [REQ-WORKFLOW-001](../requirements/skill-contracts.md#req-workflow-001) when considering evidence or checks; requirements do not imply test code. English output follows [REQ-CONTEXT-001](../requirements/skill-contracts.md#req-context-001).
