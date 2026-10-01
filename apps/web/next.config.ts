import type { NextConfig } from "next";
import fs from "fs";
import path from "path";

const workspaceRoot = path.resolve(__dirname, "../..");

function parseEnvValue(rawValue: string): string {
  const value = rawValue.trim().replace(/\s+#.*$/, "");
  const quote = value[0];

  if (
    (quote === '"' || quote === "'") &&
    value[value.length - 1] === quote
  ) {
    return value.slice(1, -1);
  }

  return value;
}

function loadWorkspaceEnvFile(fileName: string) {
  const filePath = path.join(workspaceRoot, fileName);
  if (!fs.existsSync(filePath)) return;

  for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;

    const [, key, rawValue] = match;
    if (process.env[key] === undefined) {
      process.env[key] = parseEnvValue(rawValue);
    }
  }
}

for (const fileName of [".env.local", ".env"]) {
  loadWorkspaceEnvFile(fileName);
}

const nextConfig: NextConfig = {
  output: "standalone",
  outputFileTracingRoot: workspaceRoot,
  turbopack: {
    root: workspaceRoot,
    serverExternalPackages: ["@prisma/client", "prisma"],
  },
};

export default nextConfig;
