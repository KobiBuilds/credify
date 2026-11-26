---
name: new-provider-adapter
description: Implements and registers a new pluggable provider adapter (Credential Standard, Encryption, Storage, Email, Auth, Domain, Wallet, LMS, or Billing) without introducing provider-specific branches in core logic. Use when adding integrations.
---
# Pluggable Provider Adapter Workflow

1. Locate the target interface and manager registry in `libraries/server/src/providers/<category>/` (or `libraries/server/src/credentials/` for credential standards).
2. Review existing sibling providers in that folder to match constructor injection, error handling, timeouts (`AbortSignal.timeout`), and logging conventions.
3. Implement the new `<name>.provider.ts` strictly satisfying the shared TypeScript interface.
   - **Rule:** Never add `if (provider === "<name>")` or read `process.env.*_PROVIDER` inside generic domain services, controllers, or orchestrator workflows (`CONSTITUTION.md` Law #9; enforced by ESLint). Extend the provider interface if new capabilities are required.
4. Register the adapter in the category's `<category>.manager.ts` and export it in `libraries/server/src/server.module.ts`.
5. Add required environment variable validation to `ConfigurationChecker` in `libraries/helpers/src/configuration/configuration.checker.ts`, document placeholders in `.env.example`, and forward any new E2E-relevant env vars in `turbo.json` `test:e2e.passThroughEnv`.
6. Write Vitest unit tests covering the provider contract and manager selection (plus live integration/E2E tests per `ADR-007` when persistence/HTTP/external adapters are touched), then run `pnpm run verify` and `pnpm run test:e2e`.
