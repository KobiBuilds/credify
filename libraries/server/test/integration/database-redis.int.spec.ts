import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaService } from "../../src/database/prisma.service.js";
import {
  assertSafeTestDatabaseUrl,
  flushTestRedis,
  pingRedis,
  resetTestDatabase,
} from "./helpers/live-stack.js";

describe("Live Stack Integration (PostgreSQL 18.7 + Redis 8)", () => {
  let prisma: PrismaService;

  beforeAll(async () => {
    assertSafeTestDatabaseUrl(process.env.DATABASE_URL);
    prisma = new PrismaService();
    await prisma.onModuleInit();
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.onModuleDestroy();
    }
  });

  it("rejects destructive test resets against non-_test database names unless explicitly overridden", () => {
    const previousOverride = process.env.CREDIFY_E2E_ALLOW_RESET;
    delete process.env.CREDIFY_E2E_ALLOW_RESET;

    try {
      expect(() =>
        assertSafeTestDatabaseUrl("postgresql://postgres:dev_only@localhost:5432/credify"),
      ).toThrow(/Refusing destructive test reset/);

      expect(
        assertSafeTestDatabaseUrl("postgresql://postgres:dev_only@localhost:5432/credify_test"),
      ).toContain("/credify_test");
    } finally {
      if (previousOverride !== undefined) {
        process.env.CREDIFY_E2E_ALLOW_RESET = previousOverride;
      }
    }
  });

  it("connects to live PostgreSQL via PrismaService and supports safe table reset", async () => {
    const rows = await prisma.$queryRawUnsafe<Array<{ ok: number }>>("SELECT 1 AS ok");
    expect(rows[0]?.ok).toBe(1);

    const truncatedCount = await resetTestDatabase(process.env.DATABASE_URL);
    expect(truncatedCount).toBeGreaterThanOrEqual(0);
  });

  it("connects to live Redis and supports clean FLUSHDB under test guard", async () => {
    const pong = await pingRedis(process.env.REDIS_URL);
    expect(pong).toBe("PONG");

    const flushed = await flushTestRedis(process.env.REDIS_URL, process.env.DATABASE_URL);
    expect(flushed).toBe("OK");
  });
});
