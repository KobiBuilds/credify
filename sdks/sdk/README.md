# `@credify/sdk`

Official **MIT-licensed** TypeScript SDK for [Credify](https://github.com/KobiBuilds/credify) digital credentials (Open Badges 3.0 & W3C Verifiable Credentials).

- Zero runtime dependencies (uses native `fetch` and WebCrypto `crypto.subtle`)
- Works in Node.js `>= 20`, browsers, Cloudflare Workers, and Deno/Bun
- Automatic `Idempotency-Key` generation & `429`/`503` retry with `Retry-After`
- Typed OpenAPI v1 models (`credentials`, `batches`, `templates`, `rosters`, `webhooks`, `jobs`, `auditLogs`, `endorsements`, `verify`)
- Constant-time HMAC-SHA256 webhook signature verification (`verifyWebhookSignature`)
- Drop-in `CertifierCompatClient` migration shim

## Installation

```bash
npm install @credify/sdk
# or
pnpm add @credify/sdk
```

## Quick Start

```ts
import { CredifyClient, verifyWebhookSignature } from "@credify/sdk";

const credify = new CredifyClient({
  apiKey: process.env.CREDIFY_API_KEY!,
  baseUrl: "https://your-credify.example.com/api/v1",
});

// Issue a verifiable Open Badges 3.0 credential
const credential = await credify.credentials.issue({
  templateId: "tpl_123",
  recipientName: "Ada Lovelace",
  recipientEmail: "ada@example.edu",
  achievementName: "Distributed Systems Architecture",
  achievementDescription: "Completed the capstone systems project.",
});

console.log(credential.id, credential.portalUrl);
```

### Webhook Signature Verification

```ts
import { verifyWebhookSignature, WEBHOOK_SIGNATURE_HEADER } from "@credify/sdk";

const verified = await verifyWebhookSignature({
  payload: rawRequestBody,
  signatureHeader: request.headers.get(WEBHOOK_SIGNATURE_HEADER) ?? undefined,
  secret: process.env.CREDIFY_WEBHOOK_SECRET!,
});
```

### Certifier Compatibility Shim

```ts
import { CertifierCompatClient } from "@credify/sdk";

const client = new CertifierCompatClient({
  apiKey: process.env.CREDIFY_API_KEY!,
  baseUrl: "https://your-credify.example.com/api/v1",
  defaultTemplateId: "tpl_123",
});

await client.credentials.createAndIssue({
  recipient: { name: "Ada Lovelace", email: "ada@example.edu" },
});
```

## License

[MIT](https://github.com/KobiBuilds/credify/blob/main/sdks/sdk/LICENSE)
