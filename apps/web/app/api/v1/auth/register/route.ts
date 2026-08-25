import { NextResponse } from "next/server";

// Self-service registration is disabled. New accounts must be requested and
// created manually by an administrator.
export async function POST() {
  return NextResponse.json(
    {
      error:
        "Self-service registration is disabled. Please request an account instead.",
    },
    { status: 410 },
  );
}
