# What kind of change does this PR introduce?

<!--
Describe the change concretely (not just "Bug fix" or "Feature").
State the type, area touched (backend, orchestrator, frontend, libraries/server, sdks, docs),
key files/endpoints changed, and what deliberately stayed unchanged.
-->

# Spec Reference (Optional for bug fixes & docs)

<!-- For large features, link the spec in specs/features/FXXX-*.md. For bug fixes, docs, or small improvements, write "N/A — scoped fix/docs". -->

- Spec: N/A (or `specs/features/FXXX-...md`)

# Why was this change needed?

<!-- Link related issues (e.g., Fixes #123) and explain the motivation. -->

# QA

<!--
Provide concrete, numbered checkbox steps a reviewer can follow to verify this PR
(setup, action, expected result). Do NOT write TBD or place steps inside code fences.

Example:
1. [ ] Start local Postgres 18.7 & Redis 8 (`docker compose up -d postgres redis`)
2. [ ] Run `pnpm run verify`
3. [ ] Confirm all lint, typecheck, test, and build tasks exit 0
-->

1. [ ] 

# Checklist

- [ ] **Contributor License Agreement:** I have read the [ICLA](https://github.com/KobiBuilds/credify/blob/main/ICLA.md) (or [CCLA](https://github.com/KobiBuilds/credify/blob/main/CCLA.md) for organizations) and agree to contribute under its terms.
- [ ] I ran `pnpm run verify` (`repo:check`, `lint`, `format:check`, `typecheck`, `test`, `build`) locally.
- [ ] No secrets or credentials were added to configuration or test fixtures.
- [ ] Any `sdks/*` changes respect the MIT license boundary (no imports from `apps/*` or `libraries/server/*`).
- [ ] I have filled in `# QA` above with runnable verification steps.
