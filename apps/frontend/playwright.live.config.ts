import { defineConfig, devices } from "@playwright/test";

const liveFrontendUrl = (process.env.LIVE_FRONTEND_URL?.trim() || "http://localhost:3000").replace(
  /\/+$/,
  "",
);

export default defineConfig({
  testDir: "./test/e2e/live",
  testMatch: "**/*.live.spec.ts",
  fullyParallel: false,
  workers: 1,
  retries: 1,
  timeout: 120_000,
  expect: {
    timeout: 20_000,
  },
  outputDir: "./test-results/live/artifacts",
  reporter: [
    ["list"],
    ["json", { outputFile: "./test-results/live/results.json" }],
    ["html", { outputFolder: "./test-results/live/html-report", open: "never" }],
  ],
  use: {
    baseURL: liveFrontendUrl,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium-live",
      use: {
        ...devices["Desktop Chrome"],
      },
    },
  ],
  // Strictly zero webServer entries — targets an already-running or deployed environment (F024 §4.1)
});
