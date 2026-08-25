import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "prisma/config";

const rootDir = dirname(fileURLToPath(import.meta.url));
const envFile = resolve(rootDir, "apps/web/.env");

if (existsSync(envFile) && typeof process.loadEnvFile === "function") {
  process.loadEnvFile(envFile);
}

export default defineConfig({
  schema: resolve(rootDir, "apps/web/prisma/schema.prisma"),
});
