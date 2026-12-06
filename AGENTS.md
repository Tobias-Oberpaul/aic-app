# Working in this repository

Start at the [repository navigation](aic-app-documentation.md) and follow the affected area.

## Product Assistant

Follow [Product Assistant](product-assistant-documentation.md) for the installed skills and their scope.
Find the intended behavior in [central AIC requirements](https://github.com/Tobias-Oberpaul/ai-companion/blob/codex/project-structure/docs/requirements-documentation.md). Find the implementation
and its dependencies through [local documentation](apps/user/README.md). For material
alternatives or rationale, start with the owning document and follow its linked
decision record when available. Access to the central requirements requires access
to the development repository. If unavailable, use confirmed requirements supplied
with the task and identify any gaps. Write new and updated project documentation in English.

Update affected requirements for intentional behavior changes. Keep implementation
notes beside the relevant resources, and capture consequential decisions with their
evidence and lifecycle status. After changes, run `npm run --silent docs:finish`
once from this checkout. See the repository documentation for the check scope.
