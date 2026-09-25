import { existsSync } from "node:fs";
import { resolve } from "node:path";

function loadEnvFile(path: string): void {
  if (existsSync(path) && typeof process.loadEnvFile === "function") {
    process.loadEnvFile(path);
  }
}

export function loadWorkerEnv(cwd = process.cwd()): void {
  const roots = Array.from(new Set([
    resolve(cwd, "../.."),
    cwd,
  ]));

  for (const root of roots) {
    loadEnvFile(resolve(root, ".env"));
    loadEnvFile(resolve(root, ".env.local"));
  }
}
