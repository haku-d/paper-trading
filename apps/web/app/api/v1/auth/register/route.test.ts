import { describe, expect, it } from "vitest";
import { POST } from "./route";

describe("POST /api/v1/auth/register", () => {
  it("rejects self-service registration", async () => {
    const res = await POST();
    const body = await res.json();

    expect(res.status).toBe(410);
    expect(body.error).toContain("Self-service registration is disabled");
  });
});
