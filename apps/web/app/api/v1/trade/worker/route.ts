import { NextResponse } from "next/server";
import { auth } from "@/auth";
import {
  getExecutionPlaneWorkerStatus,
  startExecutionPlaneWorker,
  stopExecutionPlaneWorker,
} from "@/worker/execution-plane";

export const runtime = "nodejs";

type WorkerAction = "start" | "stop";

async function requireSession() {
  const session = await auth();
  return session?.user?.id ? session : null;
}

export async function GET() {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  return NextResponse.json({ worker: getExecutionPlaneWorkerStatus() });
}

export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const action = typeof body === "object" && body !== null && "action" in body
    ? (body.action as WorkerAction)
    : null;

  if (action === "start") {
    const config = getExecutionPlaneWorkerStatus().config;
    const autonomousPaperEngine = typeof body === "object" && body !== null && "autonomousPaperEngine" in body
      ? Boolean((body as Record<string, unknown>).autonomousPaperEngine)
      : config.autonomousPaperEngine;

    startExecutionPlaneWorker({
      ...config,
      autonomousPaperEngine,
      scannerUserId: session.user.id,
    });
  } else if (action === "stop") {
    stopExecutionPlaneWorker();
  } else {
    return NextResponse.json(
      { error: "Invalid action. Use 'start' or 'stop'." },
      { status: 422 },
    );
  }

  return NextResponse.json({ worker: getExecutionPlaneWorkerStatus() });
}
