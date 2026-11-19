---
id: ADR-002
title: Pure ESM Stack (NestJS 12, Prisma 7, pnpm 12, Vitest 5, PostgreSQL 18.7, Redis 8)
status: accepted
date: 2026-11-19
---

# ADR-002 — Pure ESM Stack & Version Pinning

## Context
In the Credify PoC, combining CommonJS NestJS 11 + Jest with pure-ESM Open Badges 3.0 libraries (`@digitalbazaar/*`, `jsonld-signatures`) required brittle Jest `transformIgnorePatterns` and `require()` workarounds. Meanwhile, NestJS 12, Prisma 7, and Vitest 5 are all stable Pure-ESM releases, and PostgreSQL 19.0 released on 2026-11-19.

## Decision
- Standardize on **Pure ESM (`"type": "module"`, `module: "NodeNext"`)** across all workspaces with **pnpm 12** + **Turborepo**.
- Use **NestJS 12** + **Vitest 5** (eliminating CJS/Jest ESM friction) and **Pure-ESM Auth** (`crypto.scrypt`, `jose`, `openid-client`) instead of legacy CJS Passport/bcrypt wrappers.
- Use **Prisma 7** (`prisma.config.ts`, `prisma-client`, `@prisma/adapter-pg`) for its Rust-free query compiler and lean multi-arch containers.
- Pin **Node.js 24 LTS** (broadest native prebuild support for `@resvg/resvg-js`), **PostgreSQL 18.7** (mature minor patch line), **Redis 8** (AGPLv3 tri-licensed), and **Next.js 16**.
- Run a weekly `compat-canary.yml` CI workflow against **Node 26 LTS** and **PostgreSQL 19**; promote default Postgres to `19.1+` once Temporal/backup images soak.

## Alternatives Considered
- **NestJS 11 + Prisma 6 + Jest:** Rejected because it inherits the PoC's CJS/ESM impedance mismatch and Rust query engine binary bloat.
- **PostgreSQL 19.0 default on Day 0:** Deferred to `compat-canary.yml` until `19.1+` and backup/Temporal images mature.

## Consequences
- Every relative TS import in `NodeNext` ESM modules uses explicit `.js` extensions (or bundler resolution in Next.js/tsup).
- CI enforces `prisma generate` cleanly via `prisma.config.ts` without requiring live DB credentials during build steps.
