// instrumentation.ts — runs once when the Next.js server initialises
// https://nextjs.org/docs/app/building-your-application/optimizing/instrumentation

export async function register() {
  // Keep Node-only dependencies out of non-Node instrumentation bundles.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { registerNodeInstrumentation } = await import("./instrumentation-node");
    registerNodeInstrumentation();
  }
}

export async function cleanup() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { cleanupNodeInstrumentation } = await import("./instrumentation-node");
    cleanupNodeInstrumentation();
  }
}
