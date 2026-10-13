import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
if (args.some((arg) => arg !== "--migrations")) throw new Error("Usage: test-v2-postgres.ts [--migrations]");
const verifyMigrations = args.includes("--migrations");
const port = 55439;
const url = `postgresql://v2_test@127.0.0.1:${port}/trading_engine_v2_test?schema=public`;
const pgBin = process.env.PG_BIN;
const binary = (name: string) => pgBin ? join(pgBin, name) : name;
const env: NodeJS.ProcessEnv = {
  // libpq PGHOSTADDR/PGSERVICE can override createdb's explicit host. Do not
  // inherit any connection/service/authentication options from the application.
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("PG"))),
  NODE_ENV: "test",
  DATABASE_URL: url,
  DIRECT_URL: url,
  RUN_V2_POSTGRES_TESTS: "1",
  RUN_POSTGRES_INTEGRATION_TESTS: "1",
  STRATEGY_V2_ENABLED: "true",
};

function run(command: string, args: string[], timeout = 120_000, capture = false): string {
  const result = spawnSync(command, args, { cwd: appRoot, env, stdio: capture ? "pipe" : "inherit", encoding: "utf8", timeout });
  if (capture) {
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
  }
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} exited with ${result.status ?? result.signal}`);
  return result.stdout ?? "";
}

async function assertPortAvailable() {
  await new Promise<void>((accept, reject) => {
    const server = createServer();
    server.once("error", () => reject(new Error(`Port ${port} is occupied; refusing to use any existing PostgreSQL server`)));
    server.listen(port, "127.0.0.1", () => server.close((error) => error ? reject(error) : accept()));
  });
}

async function main() {
  // No application URL is ever used. All data belongs to a freshly initialized cluster.
  const version = spawnSync(binary("postgres"), ["--version"], { encoding: "utf8", timeout: 10_000 });
  if (version.error || version.status !== 0 || !/PostgreSQL\) 16\./.test(version.stdout)) {
    throw new Error("PostgreSQL 16 binaries are required on PATH, or set PG_BIN to their directory");
  }
  await assertPortAvailable();
  // Keep the owned temporary directory within the project for sandboxed execution.
  const root = mkdtempSync(join(appRoot, ".v2-postgres-"));
  const data = join(root, "data");
  const socket = join(root, "socket");
  const log = join(root, "postgres.log");
  mkdirSync(socket);
  let initialized = false;
  let started = false;
  let primaryFailure: unknown;
  try {
    console.info(`Isolated PostgreSQL 16 verification at 127.0.0.1:${port}; cluster ${root}`);
    run(binary("initdb"), ["-D", data, "-U", "v2_test", "--auth-local=trust", "--auth-host=trust", "--no-locale", "-E", "UTF8"]);
    initialized = true;
    run(binary("pg_ctl"), ["-D", data, "-l", log, "-o", `-h 127.0.0.1 -p ${port} -k ${socket}`, "-w", "start"], 30_000);
    started = true;
    run(binary("createdb"), ["-h", "127.0.0.1", "-p", String(port), "-U", "v2_test", "trading_engine_v2_test"]);
    // Both modes target only the fresh cluster. Never run the build/seed scripts.
    if (verifyMigrations) {
      run("pnpm", ["exec", "prisma", "migrate", "deploy", "--schema", "prisma/schema.prisma"]);
      run("pnpm", ["exec", "prisma", "migrate", "status", "--schema", "prisma/schema.prisma"]);
      // A second deploy must be a no-op, not a second application of historical DDL.
      const redeploy = run("pnpm", ["exec", "prisma", "migrate", "deploy", "--schema", "prisma/schema.prisma"], 120_000, true);
      if (!redeploy.includes("No pending migrations to apply")) throw new Error("Migration redeploy did not report a no-op");
      run("pnpm", ["exec", "prisma", "migrate", "diff", "--from-url", url, "--to-schema-datamodel", "prisma/schema.prisma", "--exit-code"]);
      console.info("Migration history applied, redeploy completed, and Prisma schema parity verified (diff exit code 0).");
    } else {
      run("pnpm", ["exec", "prisma", "db", "push", "--skip-generate", "--schema", "prisma/schema.prisma"]);
    }
    run("pnpm", ["exec", "vitest", "run", "lib/trading-engine/__tests__/v2-sandbox-lifecycle.postgres.test.ts", "lib/trading-engine/__tests__/risk-reservations.postgres.test.ts"], 180_000);
  } catch (error) {
    primaryFailure = error;
    if (started) {
      try { console.error(readFileSync(log, "utf8")); }
      catch (logError) { console.error("Could not read owned PostgreSQL log", logError); }
    }
    throw error;
  } finally {
    try {
      if (initialized) {
        // Attempt stop even when pg_ctl start had an ambiguous response.
        const status = spawnSync(binary("pg_ctl"), ["-D", data, "status"], { timeout: 10_000, stdio: "ignore" });
        if (status.status === 0) run(binary("pg_ctl"), ["-D", data, "-m", "fast", "-w", "stop"], 30_000);
        else if (status.status !== 3) throw new Error(`Cannot confirm cluster stopped; retained ${root}`);
      }
      rmSync(root, { recursive: true, force: true });
      console.info("Owned PostgreSQL cluster stopped and removed; application databases untouched.");
    } catch (cleanupError) {
      if (primaryFailure) throw new AggregateError([primaryFailure, cleanupError],
        `Verification failed: ${String(primaryFailure)}; cleanup also failed: ${String(cleanupError)}`);
      throw cleanupError;
    }
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
