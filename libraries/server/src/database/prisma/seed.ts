import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { PrismaPg } from "@prisma/adapter-pg";
import { generatePrefixedId } from "@credify/helpers";
import { PrismaClient } from "../generated/prisma/client.js";
import { SYSTEM_ROLE_KEYS, SYSTEM_ROLES } from "../../domains/rbac/rbac.constants.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
for (const envPath of new Set([
  path.resolve(process.cwd(), ".env"),
  path.resolve(__dirname, "../../../../../.env"),
])) {
  if (fs.existsSync(envPath)) {
    dotenv.config({ path: envPath, quiet: true });
  }
}

async function seed(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL must be set to run database seed.");
  }

  let schema: string | undefined;
  try {
    const parsedSchema = new URL(connectionString).searchParams.get("schema")?.trim();
    if (parsedSchema && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(parsedSchema)) {
      schema = parsedSchema;
    }
  } catch {
    schema = undefined;
  }

  const adapter = new PrismaPg({ connectionString }, schema ? { schema } : undefined);
  const prisma = new PrismaClient({ adapter });

  try {
    for (const key of SYSTEM_ROLE_KEYS) {
      const def = SYSTEM_ROLES[key];
      const existing = await prisma.role.findFirst({
        where: { organizationId: null, key: def.key },
        select: { id: true },
      });
      if (existing) {
        await prisma.role.update({
          where: { id: existing.id },
          data: {
            displayName: def.displayName,
            description: def.description,
            permissions: [...def.permissions],
            isSystem: def.isSystem,
          },
        });
      } else {
        await prisma.role.create({
          data: {
            id: generatePrefixedId("rol"),
            organizationId: null,
            key: def.key,
            displayName: def.displayName,
            description: def.description,
            permissions: [...def.permissions],
            isSystem: def.isSystem,
          },
        });
      }
    }
    console.log(`Seeded ${SYSTEM_ROLE_KEYS.length} system roles successfully.`);
  } finally {
    await prisma.$disconnect();
  }
}

void seed().catch((err: unknown) => {
  console.error("Failed to seed database:", err);
  process.exit(1);
});
