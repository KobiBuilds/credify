# `apps/frontend` Rules

`apps/frontend` is a Next.js 16 App Router application using Tailwind CSS v4, SWR, and owned UI primitives from `@credify/react-shared`.

## Mandatory Rules

1. **Zero Third-Party UI Component Libraries (Strict Owned-UI Rule):** Never install Mantine, Chakra, MUI, Radix, or external component kits. Use owned native components in `libraries/react-shared` (built with Tailwind v4 semantic tokens, native `<dialog>`, popover, and `lucide-react`).
2. **SSR Runtime Env Injection (`VariableContext`):** Never reference `process.env.NEXT_PUBLIC_*` inside client components. Server layouts (`force-dynamic`) pass runtime config into `<VariableContextComponent>`, and client code reads it exclusively via `useVariables()`.
3. **SWR Hook Discipline:** Follow `react-hooks/rules-of-hooks` strictly—define one top-level SWR hook per endpoint. Never return an object of methods containing nested `useSWR(...)` calls, and never disable hook lint rules.
4. **White-Label Host Awareness:** Public portal routes (`/c/[id]`, `/verify`) must resolve tenant branding, canonical links, and OpenGraph metadata from the active request host (custom CNAME) without hardcoding `credify.dev` or leaking Credify watermarks when white-labeled.
5. **License Isolation:** Never import `@credify/server` in frontend code; communicate exclusively through typed REST endpoints.
