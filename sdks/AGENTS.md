# `sdks/` Rules (MIT License Zone)

Every package under `sdks/*` (`@credify/sdk`, `@credify/cli`, `@credify/react-verify`, `@credify/react-certificate`) is distributed under the **MIT License**.

## Mandatory Rules

1. **Strict MIT Boundary:** Never import from `apps/*`, `libraries/server/*`, `@credify/server`, or `@credify/react-shared` (which are `AGPL-3.0`). ESLint (`no-restricted-imports`) and CI enforce this boundary.
2. **License Metadata:** Each `sdks/<pkg>/` directory must retain its own `LICENSE` (MIT) file and `"license": "MIT"` in `package.json`.
3. **Dual Bundle Output:** Build every SDK package with `tsup` emitting both ESM + CJS (where applicable) and TypeScript declarations (`dts: true`) with explicit `"exports"` maps.
4. **Minimal Dependencies:** Keep runtime dependencies minimal so consumers embedding `<CredentialVerifier />` or `@credify/sdk` experience zero bloat.
5. **Verification:** Every SDK package must include Vitest tests covering its public API surface and pass `pnpm --filter @credify/<pkg> build test typecheck`.
