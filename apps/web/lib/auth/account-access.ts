import type { AccountMode } from "@prisma/client";
import type { RequestAuth } from "./request-auth";

type AccountAccessAction = "read" | "write";

const ENGINE_ADMIN_SCOPE = "engine:admin";

type AccountAccessWhere = {
  userId: string;
  id?: string;
  mode?: AccountMode | { in: AccountMode[] };
};

function scopeFor(mode: AccountMode, action: AccountAccessAction): string {
  return `${mode.toLowerCase()}:${action}`;
}

export function allowedAccountModes(
  requestAuth: RequestAuth,
  action: AccountAccessAction,
): AccountMode[] {
  if (requestAuth.mode !== "api_key") return ["SANDBOX", "LIVE"];

  const scopes = requestAuth.scopes ?? [];
  return (["SANDBOX", "LIVE"] as AccountMode[]).filter((mode) =>
    scopes.includes(scopeFor(mode, action)),
  );
}

export function buildAccountAccessWhere(
  requestAuth: RequestAuth,
  action: AccountAccessAction,
): AccountAccessWhere | null {
  const modes = allowedAccountModes(requestAuth, action);
  if (modes.length === 0) return null;

  return {
    userId: requestAuth.userId,
    ...(requestAuth.accountId ? { id: requestAuth.accountId } : {}),
    ...(modes.length === 1 ? { mode: modes[0] } : { mode: { in: modes } }),
  };
}

export function canAccessAccountMode(
  requestAuth: RequestAuth,
  mode: AccountMode,
  action: AccountAccessAction,
): boolean {
  return allowedAccountModes(requestAuth, action).includes(mode);
}

export function canAccessEngineAdministration(requestAuth: RequestAuth): boolean {
  return requestAuth.mode === "session" || requestAuth.scopes.includes(ENGINE_ADMIN_SCOPE);
}
