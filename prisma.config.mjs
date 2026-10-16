import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "prisma/config";

const rootDir = dirname(fileURLToPath(import.meta.url));
const envFiles = [
  resolve(rootDir, "apps/web/.env"),
  resolve(rootDir, "apps/web/.env.local"),
];

if (typeof process.loadEnvFile === "function") {
  for (const envFile of envFiles) {
    if (existsSync(envFile)) process.loadEnvFile(envFile);
  }
}

export default defineConfig({
  schema: resolve(rootDir, "apps/web/prisma/schema.prisma"),
});
