/**
 * V2 Strategy Dispatcher — the single entry point for running the
 * autonomous chart-signal pipeline, regardless of strategy version.
 *
 * Selects v1 or v2 based on the active profile's schemaVersion and the
 * `STRATEGY_V2_ENABLED` flag. Existing call sites (worker scheduler,
 * dashboard, admin actions) can call this function without knowing about
 * the v1/v2 split.
 *
 *   - v1 path: `runAutonomousChartSignalForSymbol` (unchanged)
 *   - v2 path: `runV2AutonomousChartSignalForSymbol` (Phase 9)
 *
 * The dispatcher is non-breaking: v1 behavior is identical to calling
 * the v1 function directly.
 */
import { runAutonomousChartSignalForSymbol, type RunAutonomousChartSignalForSymbolOptions } from "./autonomous-chart-signal-runner";
import { runV2AutonomousChartSignalForSymbol, type V2RunnerSymbolResult } from "./v2-runner-integration";
import { getOrCreateActiveTradingProfile } from "./trading-profile-repository";
import { STRATEGY_V2_ENABLED, TRADING_PROFILE_V2_SCHEMA_VERSION } from "./trading-profile";

/** Union of v1 and v2 runner results. */
export type DispatcherSymbolResult =
  | (Awaited<ReturnType<typeof runAutonomousChartSignalForSymbol>>)
  | (V2RunnerSymbolResult);

/** Runner options plus an explicit v2 routing opt-out. */
export type DispatcherOptions = RunAutonomousChartSignalForSymbolOptions & {
  useV2Strategy?: boolean;
};

/**
 * Dispatch to the appropriate runner based on the active profile version.
 *
 * v2 path runs when:
 *   - `STRATEGY_V2_ENABLED` is true (Phase 1 flag), AND
 *   - the active profile's `schemaVersion` is `trading-profile.v2`, AND
 *   - `useV2Strategy` is not explicitly false.
 *
 * v1 path runs otherwise. Both runners receive the selected profile record.
 */
export async function runAutonomousChartSignalDispatcher(
  options: DispatcherOptions,
): Promise<DispatcherSymbolResult> {
  if (!options.accountId) {
    return { outcome: "BLOCKED", symbol: options.symbol, reasonCodes: ["ACCOUNT_REQUIRED"] };
  }

  const activeProfile = options.runtimeProfile ?? await getOrCreateActiveTradingProfile({
    userId: options.userId,
    accountId: options.accountId,
  });
  if (activeProfile.profile.userId !== options.userId || activeProfile.profile.accountId !== options.accountId) {
    return { outcome: "BLOCKED", symbol: options.symbol, reasonCodes: ["RUNTIME_PROFILE_OWNERSHIP_MISMATCH"] };
  }
  const useV2 = options.useV2Strategy !== false
    && STRATEGY_V2_ENABLED
    && activeProfile.snapshot.schemaVersion === TRADING_PROFILE_V2_SCHEMA_VERSION;
  const selectedVersion = useV2 ? "v2" : "v1";
  console.debug("[StrategyDispatcher] Selected strategy version", {
    userId: options.userId,
    accountId: options.accountId,
    symbol: options.symbol,
    profileId: activeProfile.profile.id,
    profileVersionId: activeProfile.version.id,
    profileVersion: activeProfile.version.version,
    strategyV2Enabled: STRATEGY_V2_ENABLED,
    activeProfileSchemaVersion: activeProfile.snapshot.schemaVersion,
    isV2Schema: activeProfile.snapshot.schemaVersion === TRADING_PROFILE_V2_SCHEMA_VERSION,
    selectedVersion,
  });
  const runnerOptions = { ...options, accountId: options.accountId, runtimeProfile: activeProfile };
  if (useV2) {
    return runV2AutonomousChartSignalForSymbol(runnerOptions);
  }
  return runAutonomousChartSignalForSymbol(runnerOptions);
}