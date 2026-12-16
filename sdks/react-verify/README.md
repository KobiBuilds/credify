# `@credify/react-verify`

Official **MIT-licensed**, zero-dependency React credential verification widget for [Credify](https://github.com/KobiBuilds/credify) (`did:web` + Open Badges 3.0 + W3C Verifiable Credentials).

- Lightweight (`< 15 KB` gzipped), React `18` & `19` compatible (`"use client"` ready)
- Verifies by `credentialId` (live portal lookup) or raw `credentialJson` (JSON-LD or VC-JWT)
- Optional issuer pinning via `didWebDomain`
- Displays Open Badges 3.0 status (`VALID`, `REVOKED`, `SUSPENDED`, `EXPIRED`, `NOT_YET_VALID`, `RECIPIENT_MISMATCH`), endorsements, and `ecdsa-sd-2023` selective disclosure badges

## Installation

```bash
npm install @credify/react-verify
# or
pnpm add @credify/react-verify
```

## Quick Start

```tsx
import { CredentialVerifier } from "@credify/react-verify";

export function VerifyCredentialCard() {
  return (
    <CredentialVerifier
      credentialId="cred_123"
      apiBaseUrl="https://your-credify.example.com/api"
      didWebDomain="certs.yourorg.edu"
      theme="auto"
      showProofDetails
    />
  );
}
```

When rendered on the same origin as your Credify deployment, `apiBaseUrl` defaults to `"/api"`.

### Headless Hook (`useCredentialVerification`)

```tsx
import { useCredentialVerification } from "@credify/react-verify";

export function CustomVerifier({ id }: { id: string }) {
  const result = useCredentialVerification({
    credentialId: id,
    apiBaseUrl: "https://your-credify.example.com/api",
  });

  if (result.state === "loading") return <p>Verifying...</p>;
  if (result.state === "error") return <p>{result.error}</p>;
  if (result.state === "verified") return <p>Status: {result.data.status}</p>;
  return null;
}
```

## Props

| Prop | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `credentialId` | `string` | — | Credify credential ID to fetch and verify |
| `credentialJson` | `Record<string, unknown> \| string` | — | Raw OBv3 JSON-LD object or Compact JWS (`VC-JWT`) string |
| `apiBaseUrl` | `string` | `"/api"` | Base URL of your Credify API |
| `didWebDomain` | `string` | — | Optional expected `did:web` issuer domain (flags mismatches as `UNTRUSTED_ISSUER`) |
| `recipientIdentifier` | `string` | — | Optional email or DID to verify recipient identity match |
| `theme` | `"light" \| "dark" \| "auto"` | `"dark"` | Widget color theme |
| `compact` | `boolean` | `false` | Render compact summary layout |
| `showProofDetails` | `boolean` | `true` | Show collapsible cryptographic proof checks toggle |
| `onVerified` | `(state: VerifierState) => void` | — | Callback fired when verification state changes |

## License

[MIT](https://github.com/KobiBuilds/credify/blob/main/sdks/react-verify/LICENSE)
