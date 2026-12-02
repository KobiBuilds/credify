import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { defineConfig, devices } from "@playwright/test";

function derLen(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len]);
  const bytes: number[] = [];
  let rem = len;
  while (rem > 0) {
    bytes.unshift(rem & 0xff);
    rem >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function der(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLen(content.length), content]);
}

function derSeq(parts: readonly Buffer[]): Buffer {
  return der(0x30, Buffer.concat(parts));
}

function derOid(oid: string): Buffer {
  const nums = oid.split(".").map((n) => Number.parseInt(n, 10));
  const out: number[] = [nums[0]! * 40 + nums[1]!];
  for (let i = 2; i < nums.length; i += 1) {
    let val = nums[i]!;
    if (val === 0) {
      out.push(0);
      continue;
    }
    const enc: number[] = [];
    while (val > 0) {
      enc.unshift(val & 0x7f);
      val >>= 7;
    }
    for (let j = 0; j < enc.length - 1; j += 1) {
      enc[j] = enc[j]! | 0x80;
    }
    out.push(...enc);
  }
  return der(0x06, Buffer.from(out));
}

function createEphemeralWalletCertAndKey(commonName: string, serialByte: number) {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const spkiDer = publicKey.export({ type: "spki", format: "der" });
  const sha256RsaAlg = derSeq([derOid("1.2.840.113549.1.1.11"), Buffer.from([0x05, 0x00])]);
  const name = derSeq([
    der(0x31, derSeq([derOid("2.5.4.3"), der(0x0c, Buffer.from(commonName, "utf8"))])),
  ]);
  const validity = derSeq([
    der(0x17, Buffer.from("260101000000Z", "ascii")),
    der(0x17, Buffer.from("360101000000Z", "ascii")),
  ]);
  const tbsCert = derSeq([
    der(0xa0, der(0x02, Buffer.from([0x02]))),
    der(0x02, Buffer.from([serialByte])),
    sha256RsaAlg,
    name,
    validity,
    name,
    spkiDer,
  ]);
  const sig = sign("sha256", tbsCert, privateKey);
  const certDer = derSeq([
    tbsCert,
    sha256RsaAlg,
    der(0x03, Buffer.concat([Buffer.from([0x00]), sig])),
  ]);
  const b64 =
    certDer
      .toString("base64")
      .match(/.{1,64}/g)
      ?.join("\n") ?? "";
  const certPem = [
    ["-----BEGIN", "CERTIFICATE-----"].join(" "),
    b64,
    ["-----END", "CERTIFICATE-----"].join(" "),
  ].join("\n");
  const keyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  return { certPem, keyPem };
}

const frontendUrl = (process.env.FRONTEND_URL ?? "http://localhost:3000").replace(/\/+$/, "");
const apiBaseUrl = (process.env.API_BASE_URL ?? "http://localhost:4000/api").replace(/\/+$/, "");
const jwtSecret =
  process.env.JWT_SECRET && process.env.JWT_SECRET.trim().length >= 32
    ? process.env.JWT_SECRET
    : randomBytes(32).toString("hex");
process.env.JWT_SECRET = jwtSecret;
const encryptionLocalKey =
  process.env.ENCRYPTION_LOCAL_KEY && process.env.ENCRYPTION_LOCAL_KEY.trim().length === 64
    ? process.env.ENCRYPTION_LOCAL_KEY
    : randomBytes(32).toString("hex");

// Ephemeral runtime-generated wallet signing credentials for F017 browser E2E (zero keys in VCS)
const appleSigner = createEphemeralWalletCertAndKey("Credify Playwright Signer", 0x51);
const appleWwdr = createEphemeralWalletCertAndKey("Credify Playwright WWDR", 0x52);
const googleSa = createEphemeralWalletCertAndKey("Credify Playwright Google SA", 0x53);

const sharedServerEnv: Record<string, string> = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  ),
  NODE_ENV: "production",
  JWT_SECRET: jwtSecret,
  ENCRYPTION_PROVIDER: process.env.ENCRYPTION_PROVIDER ?? "local",
  ENCRYPTION_LOCAL_KEY: encryptionLocalKey,
  STORAGE_PROVIDER: process.env.STORAGE_PROVIDER ?? "local",
  EMAIL_PROVIDER: process.env.EMAIL_PROVIDER ?? "console",
  BILLING_ENABLED: process.env.BILLING_ENABLED ?? "false",
  DISABLE_REGISTRATION: process.env.DISABLE_REGISTRATION ?? "false",
  TEMPORAL_ADDRESS: process.env.TEMPORAL_ADDRESS ?? "127.0.0.1:7233",
  TEMPORAL_NAMESPACE: process.env.TEMPORAL_NAMESPACE ?? "default",
  TEMPORAL_TLS: process.env.TEMPORAL_TLS ?? "false",
  ALLOW_HTTP_DID_WEB: process.env.ALLOW_HTTP_DID_WEB ?? "true",
  ALLOW_PRIVATE_WEBHOOK_TARGETS: process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS ?? "true",
  ISSUER_DID_BASE_URL: process.env.ISSUER_DID_BASE_URL ?? "http://localhost:4000",
  APPLE_WALLET_PASS_TYPE_ID:
    process.env.APPLE_WALLET_PASS_TYPE_ID?.trim() || "pass.dev.credify.playwright",
  APPLE_WALLET_TEAM_ID: process.env.APPLE_WALLET_TEAM_ID?.trim() || "AB12CD34EF",
  APPLE_WALLET_SIGNER_CERT_PEM:
    process.env.APPLE_WALLET_SIGNER_CERT_PEM?.trim() || appleSigner.certPem.replace(/\n/g, "\\n"),
  APPLE_WALLET_SIGNER_KEY_PEM:
    process.env.APPLE_WALLET_SIGNER_KEY_PEM?.trim() || appleSigner.keyPem.replace(/\n/g, "\\n"),
  APPLE_WALLET_WWDR_CERT_PEM:
    process.env.APPLE_WALLET_WWDR_CERT_PEM?.trim() || appleWwdr.certPem.replace(/\n/g, "\\n"),
  GOOGLE_WALLET_ISSUER_ID: process.env.GOOGLE_WALLET_ISSUER_ID?.trim() || "3388000000022222222",
  GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL:
    process.env.GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL?.trim() ||
    "wallet-pw@credify.iam.gserviceaccount.com",
  GOOGLE_WALLET_PRIVATE_KEY_PEM:
    process.env.GOOGLE_WALLET_PRIVATE_KEY_PEM?.trim() || googleSa.keyPem.replace(/\n/g, "\\n"),
  MAIN_URL: frontendUrl,
  FRONTEND_URL: frontendUrl,
  API_BASE_URL: apiBaseUrl,
};

export default defineConfig({
  testDir: "./test/e2e",
  testMatch: "**/*.e2e.spec.ts",
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 90_000,
  expect: {
    timeout: 15_000,
  },
  use: {
    baseURL: frontendUrl,
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        launchOptions: {
          args: [
            "--host-resolver-rules=MAP certs.acme.test 127.0.0.1, MAP certs.other.test 127.0.0.1",
          ],
        },
      },
    },
  ],
  webServer: [
    {
      command: "node ../orchestrator/dist/main.js",
      url: "http://127.0.0.1:4100/health",
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
      env: {
        ...sharedServerEnv,
        PORT: "4100",
      },
    },
    {
      command: "node ../backend/dist/main.js",
      url: `${apiBaseUrl}/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
      env: {
        ...sharedServerEnv,
        PORT: "4000",
      },
    },
    {
      command: "pnpm run start",
      url: `${frontendUrl}/login`,
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
      env: {
        ...sharedServerEnv,
        PORT: "3000",
      },
    },
  ],
});
