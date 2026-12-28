import { Injectable, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/prisma/client.js";

function extractPgSchema(connectionString: string): string | undefined {
  if (!connectionString) return undefined;
  try {
    const schema = new URL(connectionString).searchParams.get("schema")?.trim();
    return schema && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(schema) ? schema : undefined;
  } catch {
    return undefined;
  }
}

function parsePositivePoolInt(raw: string | undefined, fallback: number): number {
  const parsed = Number(raw?.trim());
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor() {
    const connectionString = process.env.DATABASE_URL ?? "";
    const schema = extractPgSchema(connectionString);
    const max = parsePositivePoolInt(process.env.DB_POOL_MAX, 20);
    const connectionTimeoutMillis = parsePositivePoolInt(process.env.DB_POOL_TIMEOUT_MS, 10_000);
    const adapter = new PrismaPg(
      {
        connectionString,
        max,
        connectionTimeoutMillis,
        idleTimeoutMillis: 30_000,
      },
      schema ? { schema } : undefined,
    );
    super({ adapter });
  }

  async onModuleInit(): Promise<void> {
    if (process.env.DATABASE_URL) {
      await this.$connect();
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
