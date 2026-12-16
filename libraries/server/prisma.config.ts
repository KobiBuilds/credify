import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { defineConfig } from "prisma/config";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
for (const envPath of new Set([
  path.resolve(process.cwd(), ".env"),
  path.resolve(__dirname, "../../.env"),
])) {
  if (fs.existsSync(envPath)) {
    dotenv.config({ path: envPath, quiet: true });
  }
}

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
