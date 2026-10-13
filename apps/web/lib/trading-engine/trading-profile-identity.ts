import { z } from "zod";

const ProfileIdentitySchema = z.object({
  profileId: z.string().min(1),
  profileVersionId: z.string().min(1),
});
const VersionIdentitySchema = z.object({ id: z.string().min(1) });

export class TradingProfileIdentityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TradingProfileIdentityError";
  }
}

export function assertTradingProfileIdentity(
  snapshot: unknown,
  expected: { profileId?: string; profileVersionId: string },
): void {
  const parsed = ProfileIdentitySchema.safeParse(snapshot);
  if (!parsed.success) {
    throw new TradingProfileIdentityError("Profile snapshot must contain non-empty profileId and profileVersionId.");
  }
  if (parsed.data.profileVersionId !== expected.profileVersionId) {
    throw new TradingProfileIdentityError("Profile snapshot profileVersionId does not match version.id.");
  }
  if (expected.profileId !== undefined && parsed.data.profileId !== expected.profileId) {
    throw new TradingProfileIdentityError("Profile snapshot profileId does not match the owning profile.id.");
  }
}

// Validate an exported envelope before unwrapping/default merging can hide its identity.
// Bare snapshots and legacy override-only imports keep their existing schema validation.
export function unwrapTradingProfileImport(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || !("profile" in raw)) return raw;
  if ("version" in raw) {
    const version = VersionIdentitySchema.safeParse(raw.version);
    if (!version.success) {
      throw new TradingProfileIdentityError("Profile version envelope must contain a non-empty version.id.");
    }
    assertTradingProfileIdentity(raw.profile, { profileVersionId: version.data.id });
  }
  return raw.profile;
}
