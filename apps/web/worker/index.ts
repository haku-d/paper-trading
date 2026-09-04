import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { runExecutionPlaneWorker, resolveExecutionPlaneWorkerConfig } from "./execution-plane";

function loadEnvFile(path: string): void {
  if (existsSync(path) && typeof process.loadEnvFile === "function") {
    process.loadEnvFile(path);
  }
}

loadEnvFile(resolve(process.cwd(), ".env"));
loadEnvFile(resolve(process.cwd(), ".env.local"));

runExecutionPlaneWorker(resolveExecutionPlaneWorkerConfig()).catch((error) => {
  console.error("[ExecutionPlaneWorker] Fatal error:", error);
  process.exitCode = 1;
});
