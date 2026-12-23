import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaService, QaSeedService } from "@credify/server";
import {
  createLiveBackendApp,
  flushE2eRedis,
  resolveE2eDatabaseSchema,
  type LiveBackendApp,
} from "./helpers/e2e-app.js";

describe("F024 QaSeedService Idempotency & Production Guard (Live E2E)", () => {
  const originalEnv = { ...process.env };
  let live: LiveBackendApp;
  let prisma: PrismaService;
  let qaSeedService: QaSeedService;

  beforeAll(async () => {
    process.env.ALLOW_HTTP_DID_WEB = "true";
    process.env.EMAIL_PROVIDER = "console";

    live = await createLiveBackendApp();
    process.env.ISSUER_DID_BASE_URL = live.baseUrl;

    prisma = live.app.get(PrismaService);
    qaSeedService = live.app.get(QaSeedService);
  });

  beforeEach(async () => {
    const schema = resolveE2eDatabaseSchema();
    const quotedSchema = `"${schema.replace(/"/g, '""')}"`;
    const tables = await prisma.$queryRawUnsafe<Array<{ tablename: string }>>(
      `SELECT tablename FROM pg_tables WHERE schemaname = '${schema}' AND tablename <> '_prisma_migrations'`,
    );
    if (tables.length > 0) {
      const joined = tables
        .map((t) => `${quotedSchema}."${t.tablename.replace(/"/g, '""')}"`)
        .join(", ");
      await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${joined} RESTART IDENTITY CASCADE`);
    }
    await flushE2eRedis();
  });

  afterAll(async () => {
    process.env = { ...originalEnv };
    if (live) {
      await live.close();
    }
  });

  it("refuses to run in NODE_ENV=production without CREDIFY_QA_SEED_ALLOW=true and seeds idempotently on an empty DB", async () => {
    await expect(
      qaSeedService.runSeed({
        orgSlug: "qa-blocked-org",
        env: { NODE_ENV: "production" },
      }),
    ).rejects.toThrow(/CREDIFY_QA_SEED_ALLOW=true/);

    // First run on a completely empty database (verifies SYSTEM_ROLES precondition!)
    const first = await qaSeedService.runSeed({
      orgSlug: "qa-e2e-showcase",
      env: { NODE_ENV: "test" },
    });
    expect(first.orgSlug).toBe("qa-e2e-showcase");
    expect(first.createdAdminUser).toBe(true);
    expect(first.generatedPassword).toBeTruthy();
    expect(first.designsCount).toBe(5);
    expect(first.achievementsCount).toBe(4);
    expect(first.credentialsCount).toBe(4);
    expect(first.batchesCount).toBe(2);
    expect(first.asyncJobsCount).toBe(2);
    expect(first.auditLogsCount).toBeGreaterThanOrEqual(1);

    // Admin user can log in with the generated CSPRNG password
    const loginRes = await fetch(`${live.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: first.adminEmail,
        password: first.generatedPassword,
      }),
    });
    expect(loginRes.status).toBe(200);

    // Second run is strictly idempotent (zero duplicate credentials/designs/achievements/batches/jobs)
    const second = await qaSeedService.runSeed({
      orgSlug: "qa-e2e-showcase",
      env: { NODE_ENV: "test" },
    });
    expect(second.organizationId).toBe(first.organizationId);
    expect(second.createdAdminUser).toBe(false);
    expect(second.generatedPassword).toBeNull();
    expect(second.credentialsCount).toBe(4);

    const designCount = await prisma.designTemplate.count({
      where: { organizationId: first.organizationId },
    });
    const achievementCount = await prisma.achievement.count({
      where: { organizationId: first.organizationId },
    });
    const batchCount = await prisma.issuanceBatch.count({
      where: { organizationId: first.organizationId },
    });
    expect(designCount).toBe(5);
    expect(achievementCount).toBe(4);
    expect(batchCount).toBe(2);
  });
});
