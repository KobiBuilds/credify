---
id: ADR-001
title: Dual License Boundary (AGPL-3.0 Core + MIT SDKs)
status: accepted
date: 2026-11-19
---

# ADR-001 — Dual License Boundary (`AGPL-3.0` Core + `MIT` SDKs)

## Context
Credify aims to build an open-source digital credentials platform with a sustainable hosted Cloud business (`KobiBuilds/credify`). Competitive intelligence on Certifier, Accredible, Credly, Sertifier, and Badgr showed that MIT/Apache-2.0 licensing for a full-featured SaaS app allows agencies and rival LMS vendors to rebrand and host the software as a closed-source competitor without contributing back. Conversely, developers embedding verifiers and SDKs into commercial apps require permissive MIT licensing.

## Decision
- License all runtime applications and internal shared libraries (`apps/*`, `libraries/*`, `var/*`) under **GNU AGPL-3.0** (matching Postiz).
- License all public client packages under `sdks/*` (`@credify/sdk`, `@credify/cli`, `@credify/react-verify`, `@credify/react-certificate`) under **MIT**, each carrying its own `LICENSE` file.
- Mechanically forbid `sdks/*` from importing `apps/*` or `libraries/server/*` via ESLint `no-restricted-imports` and CI checks.

## Alternatives Considered
- **Pure MIT / Apache-2.0:** Rejected due to white-label cloud hijacking risk.
- **Pure AGPL-3.0 everywhere:** Rejected because copyleft client SDKs/React widgets deter developer adoption of `<CredentialVerifier />`.

## Consequences
- Self-hosters and universities get 100% unrestricted internal usage for free.
- External hosted SaaS forks must disclose source modifications under AGPL-3.0.
- Contributors sign an ICLA/CCLA so Credify maintains sustainable stewardship.
