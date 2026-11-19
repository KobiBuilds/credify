---
id: ADR-006
title: Zero-Third-Party-UI-Library Policy & SSR Runtime Env Injection
status: accepted
date: 2026-11-19
---

# ADR-006 — Native UI Components (`libraries/react-shared`) & SSR Runtime Config

## Context
Postiz enforces owning native UI components (`apps/frontend/src/components/ui`) rather than pulling third-party widget libraries, avoiding breaking major upgrades and achieving total control over the design system. Postiz also injects runtime environment variables from the Next.js server layout into a client `VariableContext` so a single Docker image works on any self-hosted domain without rebuilding `NEXT_PUBLIC_*` variables.

## Decision
- Build `apps/frontend` on **Next.js 16 + Tailwind CSS v4 + SWR + Lucide icons** with **zero third-party UI widget libraries** (no Mantine, Chakra, MUI, or external component kits). All primitives (`Button`, `Dialog`, `Input`, `Select`, `Toast`, `Table`) live in `libraries/react-shared` using semantic CSS tokens and native HTML elements (`<dialog>`, popover, Tailwind v4).
- Inject all runtime public configuration in `apps/frontend/src/app/layout.tsx` (`force-dynamic`) via `<VariableContextComponent>` and read it exclusively via `useVariables()`.

## Alternatives Considered
- **Shadcn / Radix / Mantine:** Rejected to maintain complete ownership, zero React 19 peer-dependency churn, and minimal bundle size.

## Consequences
- Pre-built GHCR images boot on any custom domain without image rebuilds.
- All SWR hooks follow `rules-of-hooks` strictly (one hook function per endpoint).
