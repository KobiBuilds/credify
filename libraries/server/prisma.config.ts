import "dotenv/config";
import { defineConfig } from "prisma/config";

const fallbackUrl = "postgresql://placeholder:placeholder@localhost:5432/credify?schema=public";

export default defineConfig({
  schema: "src/database/prisma/schema.prisma",
  migrations: {
    path: "src/database/prisma/migrations",
    seed: "tsx src/database/prisma/seed.ts",
  },
  datasource: {
    url: process.env.DATABASE_URL || fallbackUrl,
  },
});
