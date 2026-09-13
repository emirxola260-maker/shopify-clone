import { config as loadEnv } from "dotenv";
loadEnv({ path: [".env.local", ".env"], quiet: true });
import { defineConfig, env } from "prisma/config";

// Migrations and seeding use the direct (session-mode) connection.
// The runtime client (src/server/db.ts) uses DATABASE_URL, which is the pooled URL on Vercel.
export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "tsx --conditions=react-server prisma/seed.ts",
  },
  datasource: {
    url: env("DIRECT_URL"),
  },
});
