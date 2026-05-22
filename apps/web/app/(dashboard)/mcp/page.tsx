import Link from "next/link";
import { Button } from "@/components/ui/button";
import { ArrowRight, Key } from "lucide-react";

export default function McpSetupPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">MCP Setup</h1>
        <p className="text-muted-foreground text-sm mt-1">
          Configure your MCP client to connect to the paper trading tool server.
        </p>
      </div>

      {/* Step 1 — Generate an API Key */}
      <section className="space-y-3">
        <h2 className="text-lg font-medium">Step 1 — Generate an API Key</h2>
        <p className="text-sm text-muted-foreground">
          API keys are required to authenticate your MCP client with the server.
          Head to the{" "}
          <Link
            href="/settings/api-keys"
            className="text-primary underline underline-offset-4 hover:no-underline"
          >
            API Keys
          </Link>{" "}
          settings page to generate one.
        </p>
        <p className="text-sm text-muted-foreground">
          Once you have a key (it looks like{" "}
          <code className="font-mono text-xs bg-muted px-1.5 py-0.5 rounded">
            pt_…
          </code>
          ), use it as the value of{" "}
          <code className="font-mono text-xs bg-muted px-1.5 py-0.5 rounded">
            TRADING_API_KEY
          </code>{" "}
          in the config below.
        </p>
        <Button asChild variant="outline" size="sm">
          <Link href="/settings/api-keys">
            <Key className="size-4" />
            Go to API Keys
            <ArrowRight className="size-4" />
          </Link>
        </Button>
      </section>

      {/* Step 2 — Environment */}
      <section className="space-y-2">
        <h2 className="text-lg font-medium">Step 2 — Environment</h2>
        <pre className="overflow-x-auto rounded-md border p-3 text-sm">
          {`TRADING_API_URL=http://localhost:3000/api/v1
TRADING_API_KEY=pt_your_api_key
TRADING_MODE=sandbox`}
        </pre>
      </section>

      {/* Step 3 — Claude Desktop Config */}
      <section className="space-y-2">
        <h2 className="text-lg font-medium">Step 3 — Claude Desktop Config</h2>
        <pre className="overflow-x-auto rounded-md border p-3 text-sm">
          {`{
  "mcpServers": {
    "paper-trader": {
      "command": "node",
      "args": ["<repo>/packages/mcp-server/dist/index.js"],
      "env": {
        "TRADING_API_URL": "http://localhost:3000/api/v1",
        "TRADING_API_KEY": "pt_your_api_key",
        "TRADING_MODE": "sandbox"
      }
    }
  }
}`}
        </pre>
      </section>
    </div>
  );
}
