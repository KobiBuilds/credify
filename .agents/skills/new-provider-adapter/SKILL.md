---
name: new-provider-adapter
description: >-
  Implements and registers a new pluggable provider adapter (Credential Standard,
  Encryption, Storage, Email, Auth, Domain, Wallet, LMS, or Billing) without
  introducing provider-specific branches in core logic. Use when adding integrations.
---

# Pluggable Provider Adapter Workflow

1. Locate the target interface and manager registry in `libraries/server/src/providers/<category>/` (or `libraries/server/src/credentials/` for credential standards).
2. Review existing sibling providers in that folder to match constructor injection, error handling, and logging conventions.
3. Implement the new `<name>.provider.ts` strictly satisfying the shared TypeScript interface.
   - **Rule:** Never add `if (provider === "<name>")` inside generic domain services, controllers, or orchestrator workflows. Extend the provider interface if new capabilities are required.
4. Register the adapter in the category's `<category>.manager.ts` and export it in the NestJS module.
5. Add required environment variable validation to `ConfigurationChecker` in `libraries/helpers/src/configuration/configuration.checker.ts` and document placeholders in `.env.example`.
6. Write Vitest unit tests covering the provider contract and manager selection, then run `pnpm --filter @credify/server test` and `pnpm --filter @credify/helpers test`.
