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

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor() {
    const connectionString = process.env.DATABASE_URL ?? "";
    const schema = extractPgSchema(connectionString);
    const adapter = new PrismaPg({ connectionString }, schema ? { schema } : undefined);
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
