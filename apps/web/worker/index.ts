import { runExecutionPlaneWorker, resolveExecutionPlaneWorkerConfig } from "./execution-plane";
import { loadWorkerEnv } from "./env";

loadWorkerEnv();

runExecutionPlaneWorker(resolveExecutionPlaneWorkerConfig()).catch((error) => {
  console.error("[ExecutionPlaneWorker] Fatal error:", error);
  process.exitCode = 1;
});
