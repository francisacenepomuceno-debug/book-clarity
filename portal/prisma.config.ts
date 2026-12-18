import { defineConfig } from "prisma/config";

/**
 * Prisma 7 reads connection settings here, not in schema.prisma. Neon on Vercel provides a pooled DATABASE_URL
 * (used by the app, see src/lib/db.ts) and a direct DATABASE_URL_UNPOOLED, which migrations must use.
 */
export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  datasource: { url: process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL ?? "" },
});
