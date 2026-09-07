import { describe, expect, it } from "vitest";
import {
  allowedAccountModes,
  buildAccountAccessWhere,
  canAccessEngineAdministration,
} from "@/lib/auth/account-access";
import type { RequestAuth } from "@/lib/auth/request-auth";

const sessionAuth: RequestAuth = {
  userId: "user-1",
  accountId: null,
  scopes: ["sandbox:read", "sandbox:write"],
  mode: "session",
};

function apiKeyAuth(overrides: Partial<RequestAuth> = {}): RequestAuth {
  return {
    userId: "user-1",
    accountId: "acct-1",
    scopes: [],
    mode: "api_key",
    ...overrides,
  };
}

describe("account access helpers", () => {
  it("allows session auth to read and write both account modes", () => {
    expect(allowedAccountModes(sessionAuth, "read")).toEqual(["SANDBOX", "LIVE"]);
    expect(allowedAccountModes(sessionAuth, "write")).toEqual(["SANDBOX", "LIVE"]);
  });

  it("constrains API-key account where clauses to scoped modes and pinned account", () => {
    expect(buildAccountAccessWhere(apiKeyAuth({ scopes: ["sandbox:read"] }), "read")).toEqual({
      userId: "user-1",
      id: "acct-1",
      mode: "SANDBOX",
    });
  });

  it("denies API keys with no matching account scopes", () => {
    expect(buildAccountAccessWhere(apiKeyAuth({ scopes: ["sandbox:read"] }), "write")).toBeNull();
  });

  it("allows only sessions or API keys with engine:admin to administer the engine", () => {
    expect(canAccessEngineAdministration(sessionAuth)).toBe(true);
    expect(canAccessEngineAdministration(apiKeyAuth({ scopes: ["sandbox:write"] }))).toBe(false);
    expect(canAccessEngineAdministration(apiKeyAuth({ scopes: ["sandbox:write", "engine:admin"] }))).toBe(true);
  });
});
