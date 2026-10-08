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
import { runV2AutonomousChartSignalForSymbol, shouldUseV2Strategy, type V2RunnerSymbolResult } from "./v2-runner-integration";
import { getOrCreateActiveTradingProfile } from "./trading-profile-repository";
import { TRADING_PROFILE_V2_SCHEMA_VERSION } from "./trading-profile";

/** Union of v1 and v2 runner results. */
export type DispatcherSymbolResult =
  | (Awaited<ReturnType<typeof runAutonomousChartSignalForSymbol>>)
  | (V2RunnerSymbolResult);

/** Options for the dispatcher. Same as v1 options. */
export type DispatcherOptions = RunAutonomousChartSignalForSymbolOptions;

/**
 * Dispatch to the appropriate runner based on the active profile version.
 *
 * v2 path runs when:
 *   - `STRATEGY_V2_ENABLED` is true (Phase 1 flag), AND
 *   - the active profile's `schemaVersion` is `trading-profile.v2`.
 *
 * v1 path runs otherwise.
 */
export async function runAutonomousChartSignalDispatcher(
  options: DispatcherOptions,
): Promise<DispatcherSymbolResult> {
  if (!options.accountId) {
    return { outcome: "BLOCKED", symbol: options.symbol, reasonCodes: ["ACCOUNT_REQUIRED"] };
  }
  const useV2 = await shouldUseV2Strategy({
    userId: options.userId,
    accountId: options.accountId,
  });
  const activeProfile = await getOrCreateActiveTradingProfile({
    userId: options.userId,
    accountId: options.accountId,
  });
  const selectedVersion = useV2 ? "v2" : "v1";
  console.debug("[StrategyDispatcher] Selected strategy version", {
    userId: options.userId,
    accountId: options.accountId,
    symbol: options.symbol,
    activeProfileSchemaVersion: activeProfile.snapshot.schemaVersion,
    isV2Schema: activeProfile.snapshot.schemaVersion === TRADING_PROFILE_V2_SCHEMA_VERSION,
    selectedVersion,
  });
  if (useV2) {
    return runV2AutonomousChartSignalForSymbol({
      ...options,
      accountId: options.accountId,
    });
  }
  return runAutonomousChartSignalForSymbol(options);
}