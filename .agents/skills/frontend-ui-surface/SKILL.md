---
name: frontend-ui-surface
description: Guides building and testing Credify frontend routes, SWR hooks, and owned native UI primitives across libraries/react-shared and apps/frontend in compliance with ADR-006, ADR-008, and CONSTITUTION.md Law #10. Use when adding or modifying UI components, dashboard pages, auth/onboarding flows, or public portals.
---
# Credify Frontend & Owned UI Surface Workflow

1. **Zero Third-Party UI Widget Kits (`ADR-006`, `CONSTITUTION.md` Law #10):**
   - Never install or import `@mui/*`, `@mantine/*`, `@chakra-ui/*`, `@radix-ui/*`, `@headlessui/*`, `antd`, or `primereact` (enforced by `eslint.config.mjs`).
   - Build and extend owned native primitives in `libraries/react-shared/src/components/` using Tailwind CSS v4 semantic theme tokens (`bg-bg`, `bg-surface`, `text-fg`, `text-muted`, `border-border`, `text-brand`, `text-danger`) and native HTML elements (`<dialog>`, `<select>`, popover).
   - **Top-Layer `<dialog>` Caveat:** `<dialog>.showModal()` renders in the CSS Top Layer above `z-index` elements in `<body>`. Always sync `onClose` alongside `onCancel`, and ensure notifications (`ToastProvider`) render above modals (Top Layer popover) rather than behind `::backdrop`.

2. **SSR Runtime Configuration (`VariableContext`):**
   - Never read `process.env.NEXT_PUBLIC_*` in client components or `process.env` inside `libraries/react-shared` (enforced by ESLint).
   - Inject public runtime config exclusively from `apps/frontend/src/app/layout.tsx` (`export const dynamic = "force-dynamic"`) into `<VariableContextComponent>` and read via `useVariables()`.

3. **Shared Contracts & Strict 1-Endpoint-Per-Hook SWR (`ADR-008`):**
   - Reuse shared AGPL response interfaces and constants from `@credify/helpers` rather than duplicating backend DTO shapes manually.
   - Define **one top-level SWR hook per endpoint** in `libraries/react-shared/src/hooks/*.hooks.ts` with composite tuple keys (`["/endpoint", orgId, workspaceId]`, `null` when required tenant IDs or `enabled` flags are falsy) — strictly compliant with `react-hooks/rules-of-hooks`.
   - Use `apiFetch` (single-flight `401` refresh mutex) and `credentials: "include"` so auth tokens remain exclusively in `httpOnly` cookies.

4. **RBAC, Multi-Tenancy & Self-Host Parity (`CONSTITUTION.md` Law #3):**
   - Gate UI actions and conditional SWR fetches strictly to caller permissions (`OWNER`, `ADMIN`, `MEMBER`, `VIEWER`) and handle edge states gracefully (0-workspace `MEMBER`/`VIEWER`, non-`401` `/auth/me` errors, self-role changes).
   - When `!billingEnabled` (`selfHosted`), display unlimited parity UI with **zero** paywall or upgrade CTAs.
   - For public white-label routes (`/c/[id]`, `/verify`), resolve branding, canonical links, and OpenGraph metadata from the active request host without hardcoding `credify.dev`.

5. **Verification:**
   - Add JSDOM unit specs (`src/**/*.spec.tsx`) covering component accessibility (`aria-describedby`, `role="alert"`), role gating, and self-host parity.
   - Add or extend Playwright Chromium specs in `apps/frontend/test/e2e/*.e2e.spec.ts` for user-facing journeys.
   - Run `pnpm run verify` and `pnpm run test:e2e:browser`.
