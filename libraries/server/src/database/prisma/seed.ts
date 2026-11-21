import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client.js";
import { SYSTEM_ROLE_KEYS, SYSTEM_ROLES } from "../../domains/rbac/rbac.constants.js";

async function seed(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL must be set to run database seed.");
  }

  const adapter = new PrismaPg({ connectionString });
  const prisma = new PrismaClient({ adapter });

  try {
    for (const key of SYSTEM_ROLE_KEYS) {
      const def = SYSTEM_ROLES[key];
      await prisma.role.upsert({
        where: { key: def.key },
        update: {
          displayName: def.displayName,
          description: def.description,
          permissions: [...def.permissions],
          isSystem: def.isSystem,
        },
        create: {
          key: def.key,
          displayName: def.displayName,
          description: def.description,
          permissions: [...def.permissions],
          isSystem: def.isSystem,
        },
      });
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
