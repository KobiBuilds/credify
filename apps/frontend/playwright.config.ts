import { randomBytes } from "node:crypto";
import { defineConfig, devices } from "@playwright/test";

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
