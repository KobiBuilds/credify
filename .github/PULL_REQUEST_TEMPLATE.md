# What kind of change does this PR introduce?

<!--
Describe the change concretely (not just "Bug fix" or "Feature").
State the type, area touched (backend, orchestrator, frontend, libraries/server, sdks),
key files/endpoints changed, and what deliberately stayed unchanged.
-->

# Spec Reference

<!-- Link the approved spec in specs/features/FXXX-*.md (or explain why no spec is needed for a small bugfix/docs change) -->

- Spec: `specs/features/FXXX-...md`

# Why was this change needed?

<!-- Link related issues and explain the motivation. -->

# QA

<!--
Provide real, numbered checkbox steps a reviewer can follow to verify this PR
(setup, action, expected result). Do NOT write TBD, N/A, or place steps inside
code fences.

Example:
1. [ ] Start local Postgres 18.7 & Redis 8 (`docker compose up -d postgres redis`)
2. [ ] Run `pnpm run verify`
3. [ ] Confirm all lint, typecheck, test, and build tasks exit 0
-->

1. [ ] 

# Checklist

- [ ] This PR implements an `approved` spec (or is a scoped bug fix / documentation update).
- [ ] I ran `pnpm run verify` (`lint`, `typecheck`, `test`, `build`) locally.
- [ ] No secrets or credentials were added to configuration or test fixtures.
- [ ] Any `sdks/*` changes respect the MIT license boundary (no imports from `apps/*` or `libraries/server/*`).
- [ ] I have filled in `# QA` above with runnable verification steps.
