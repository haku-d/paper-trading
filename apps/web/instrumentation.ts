// instrumentation.ts — runs once when the Next.js server initialises
// https://nextjs.org/docs/app/building-your-application/optimizing/instrumentation

export function register() {
  // Only run in Node.js runtime (not Edge)
  if (process.env.NEXT_RUNTIME === "nodejs") {
    importAndStartOrderMonitor();
    importAndStartSnapshotter();
  }
}

export async function cleanup() {
  await importAndStopSnapshotter();
  await importAndStopOrderMonitor();
}

// Lazy imports to avoid circular deps and ensure Node.js-only code stays out of Edge
async function importAndStartOrderMonitor() {
  const { startOrderMonitor } = await import("./lib/trading/order-monitor");
  startOrderMonitor();
}

async function importAndStopOrderMonitor() {
  const { stopOrderMonitor } = await import("./lib/trading/order-monitor");
  stopOrderMonitor();
}

async function importAndStartSnapshotter() {
  const { startEquitySnapshotter } =
    await import("./lib/trading/equity-snapshotter");
  startEquitySnapshotter();
}

async function importAndStopSnapshotter() {
  const { stopEquitySnapshotter } =
    await import("./lib/trading/equity-snapshotter");
  stopEquitySnapshotter();
}
