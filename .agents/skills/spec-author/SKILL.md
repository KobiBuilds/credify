---
name: spec-author
description: >-
  Drafts and refines Credify feature specifications and Architecture Decision Records
  in specs/ before any feature implementation begins. Use when planning a new FXXX feature,
  resolving design trade-offs, or promoting a spec to approved status.
---

# Spec Authoring Workflow

1. Read [`specs/CONSTITUTION.md`](../../../specs/CONSTITUTION.md) and [`specs/ROADMAP.md`](../../../specs/ROADMAP.md) to verify constitutional alignment and upstream `depends_on` specs.
2. Copy the structure of [`specs/templates/feature-spec.template.md`](../../../specs/templates/feature-spec.template.md) (or [`adr.template.md`](../../../specs/templates/adr.template.md) for cross-cutting architectural decisions).
3. Ensure every spec explicitly documents:
   - Market wedge (`Core | W1 | W2 | W3 | Cloud`) and license zone (`AGPL-3.0 | MIT`).
   - Explicit non-goals to prevent scope creep during execution.
   - Exact Prisma 7 schema fields, encrypted fields, and explicit `select` projection requirements.
   - Typed provider interfaces (never provider-specific core branches).
   - Binary Acceptance Criteria (`AC-1`, `AC-2`, ...) and a concrete Verification Plan.
4. Cross-check against the 10 constitutional laws (decoupled revocation, zero-Chromium rendering, zero-binary Temporal payloads, zero-fork self-host parity, native UI components).
5. Register the spec in `specs/ROADMAP.md` and validate markdown formatting.
