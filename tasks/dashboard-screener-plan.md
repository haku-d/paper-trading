# Implementation Plan: Dashboard Most-Active Screener with Per-Symbol Trading Advice

## 1. Overview

Add a dashboard-accessible screener experience that shows the most active stocks, defaulting to Canada, and lets the user run the existing analysis pipeline for any screener symbol to see recommended trading advice. The first release should be read-only and decision-support oriented: it surfaces market activity, technical/rules analysis, risk context, warnings, and a disclaimer, but it does not place trades or enable autonomous execution.

## 2. Current Codebase Context

Verified existing foundations:

- Dashboard shell and navigation live under `apps/web/app/(dashboard)` and `apps/web/components/layout/Sidebar.tsx`.
- The current Markets page is `apps/web/app/(dashboard)/markets/page.tsx`; it currently combines watchlists and selected-symbol news.
- The sidebar already exposes `Markets` and `Analysis`; there is no dedicated `Screener` route yet.
- Market data REST APIs live under `apps/web/app/api/v1/market`.
- The market-data service already exposes `marketDataService.getMostActiveSymbols(limit)` in `apps/web/lib/market-data/market-data-service.ts`.
- The Yahoo adapter already implements the Canada most-active query using `scrIds=most_actives_ca`, `region=CA`, and `lang=en-CA` in `apps/web/lib/market-data/yahoo-finance.ts`.
- `MostActiveSymbol` already exists in `apps/web/lib/market-data/types.ts`.
- The existing analysis endpoint is `POST /api/v1/analysis/analyze`, implemented in `apps/web/app/api/v1/analysis/analyze/route.ts`, and delegates to `runShadowAnalysisForSymbol`.
- Analysis response contracts live in `apps/web/lib/validations/analysis.ts` and include recommendation, confidence, summary, technical setup, key levels, entry considerations, risk management, warnings, and disclaimer.
- Existing unit test conventions place route tests beside API routes and service tests under `apps/web/lib/**/__tests__`.

## 3. Goals

- Users can open a dashboard screener page from the main dashboard/navigation.
- The screener defaults to the Canada most-active stock universe.
- Users can refresh or change the number of most-active rows without leaving the page.
- Each row shows enough information to compare active symbols quickly: symbol, company name, exchange, quote type, volume, regular market price, currency, and analysis state.
- Users can run analysis for any screener symbol directly from the row.
- Analysis results present recommended trading advice in the existing app language: recommendation, confidence, summary, technical setup, entry considerations, risk management, warnings, key levels, and disclaimer.
- The implementation reuses the existing market-data and shadow-analysis pipeline instead of introducing a second advice engine.

## 4. Non-Goals for MVP

- No order placement from the screener in the first release.
- No autonomous trading or trade-plan execution.
- No persisted custom screens beyond query parameters/local component state.
- No full fundamental screener with arbitrary filters.
- No paid-provider migration in this feature slice; document Yahoo limitations and fail gracefully.
- No broad redesign of the existing Analysis page.

## 5. Product Behavior

### 5.1 Navigation and placement

Recommended MVP route:

- Add `apps/web/app/(dashboard)/screener/page.tsx` for a dedicated `/screener` page.
- Add a `Screener` sidebar item near `Markets` and `Analysis`.
- Keep `/markets` focused on watchlists/news for now to minimize churn. A later polish task can add a card linking Markets ↔ Screener.

Alternative if product wants fewer top-level nav items:

- Implement the UI as a tab inside `apps/web/app/(dashboard)/markets/page.tsx`.
- This is less discoverable and risks making Markets too dense. Use only if the user explicitly prefers no new sidebar item.

### 5.2 Default screener

- Default region: `CA`.
- Default screen: `most_active` mapped to Yahoo `most_actives_ca` by the server-side adapter.
- Default limit: `25` rows.
- Allowed limits: `10`, `25`, `50`, `100`.
- Initial sort: provider order, which is expected to be most-active ranking. The UI can also offer client-side sort by volume or price later.

### 5.3 Row actions

Each row should provide:

- Symbol link to `/markets/[symbol]`.
- `Analyze` button that calls `POST /api/v1/analysis/analyze` with default analysis settings.
- Optional `Open analysis page` link to `/analysis?symbol=SYMBOL` if that query convention is supported by `AnalysisClient`.

Default analysis request:

```json
{
  "symbol": "CNQ.TO",
  "range": "1mo",
  "interval": "5m"
}
```

### 5.4 Analysis display

MVP display should be inline on the screener page, preferably in a side panel or expandable row:

- Loading state per symbol, not a full-page spinner.
- Recommendation badge: `bullish`, `bearish`, `neutral`, or `watch`.
- Confidence badge: `low`, `medium`, `high`.
- Summary and key warnings visible without expanding too much.
- Expanded details for technical setup, key levels, entry considerations, risk management, data context, and disclaimer.
- If analysis fails, show an actionable error and keep other rows usable.

## 6. API and Contract Design

### 6.1 Screener endpoint

Add a server route:

- `GET /api/v1/market/screener?screen=most_active&region=CA&limit=25`

Request validation:

- `screen`: enum, MVP only `most_active`.
- `region`: enum, MVP `CA`, default `CA`; optionally accept `US` only after adapter support exists.
- `limit`: integer `1..100`, default `25`; UI should expose only `10`, `25`, `50`, `100`.

Response shape:

```ts
type ScreenerResponse = {
  screen: "most_active";
  region: "CA";
  generatedAt: string;
  items: MostActiveSymbol[];
  provider: {
    name: "yahoo-finance";
    delayed: boolean;
    disclaimer: string;
  };
};
```

Notes:

- The API should authenticate consistently with other dashboard APIs if this data is dashboard-only.
- Rate limit by user/session to avoid hammering Yahoo refreshes.
- Do not expose raw provider errors; log server-side and return a stable error message.

### 6.2 Market-data service

MVP can reuse `marketDataService.getMostActiveSymbols(limit)` because it already defaults to Canada. To support a validated API contract cleanly, add a thin region-aware method only if needed:

```ts
type ScreenerRegion = "CA";
type ScreenerScreen = "most_active";

getScreenerSymbols(input: {
  screen: ScreenerScreen;
  region: ScreenerRegion;
  limit: number;
}): Promise<MostActiveSymbol[]>;
```

Keep Yahoo-specific `scrIds` mapping inside `yahoo-finance.ts`, not inside API routes or React components.

### 6.3 Analysis reuse

Use the existing `POST /api/v1/analysis/analyze` endpoint for per-symbol advice. Do not add a batch analysis endpoint in MVP because:

- Analysis is more expensive than loading rows.
- Existing analysis route has rate limiting at 10/minute per user.
- Per-row interaction naturally scopes failures and loading state.

A later optimization can add an explicit `POST /api/v1/screener/analyze-batch` only after product confirms batch workflow and rate-limit expectations.

## 7. UI Architecture

Recommended component split:

```text
apps/web/app/(dashboard)/screener/page.tsx
  - server/client boundary wrapper for the route

apps/web/components/screener/ScreenerPageClient.tsx
  - state: limit, selected symbol, expanded analysis, refresh trigger
  - SWR fetch for /api/v1/market/screener
  - coordinates per-symbol analysis calls

apps/web/components/screener/MostActiveScreenerTable.tsx
  - presentational table/card list for rows
  - responsive rendering and row actions

apps/web/components/screener/ScreenerAnalysisPanel.tsx
  - renders existing AnalyzeStockSuccess content
  - can reuse AnalysisResultCard if props match cleanly
```

Reuse existing UI primitives under `apps/web/components/ui` and formatting helpers/patterns from `AnalysisClient.tsx` where practical. Avoid copy-pasting the whole Analysis page; extract small reusable presentation pieces only if it keeps the screener implementation smaller.

## 8. State, Loading, and Error Handling

- Use SWR for the screener list with a modest refresh interval such as 60 seconds, or manual refresh only if provider throttling becomes noisy.
- Keep analysis result state keyed by symbol:
  - `idle`
  - `loading`
  - `success`
  - `error`
- Disable only the clicked row's Analyze button during analysis.
- Preserve previous successful analysis until the user reruns it or reloads the page.
- Show empty state if the provider returns no most-active symbols.
- Show provider limitations/disclaimer in the page header or footer.

## 9. Security, Safety, and Compliance

- Keep all provider calls server-side; React components call only internal APIs.
- Authenticate the screener endpoint if it is under the dashboard contract.
- Apply rate limits to the screener endpoint and rely on existing analysis rate limits for analysis calls.
- Trading advice must include the existing disclaimer and should be framed as decision support, not financial advice.
- Do not include one-click buy/sell actions in MVP.
- Do not store user analysis history in this feature unless a separate privacy/product decision is made.

## 10. Testing Strategy

### 10.1 Unit and route tests

Add tests for:

- Screener validation rejects unsupported `screen`, unsupported `region`, and invalid `limit`.
- `GET /api/v1/market/screener` returns Canada most-active items and metadata.
- Route handles provider failures with a stable non-raw error response.
- Market-data adapter preserves the existing `most_actives_ca`, `region=CA`, `lang=en-CA` behavior.
- UI state/unit tests if current component tooling supports React tests in this repo.

### 10.2 Manual verification

- Visit `/screener` from the sidebar.
- Confirm Canada most-active rows load by default.
- Change limit and refresh.
- Click `Analyze` for one symbol and confirm only that row/panel loads.
- Confirm recommendation, confidence, summary, warnings, key levels, and disclaimer are visible.
- Confirm failures do not break the whole screener page.
- Confirm responsive layout on narrow viewport.

### 10.3 Commands

Use the most specific available checks first:

```sh
pnpm --filter web test -- market-data
pnpm --filter web test -- screener
pnpm --filter web test -- analysis
pnpm --filter web type-check
pnpm --filter web lint
```

Adjust test filters to actual test filenames once implemented.

## 11. Accessibility and UX Requirements

- Table/list headers must be semantic and readable by screen readers.
- Buttons need accessible labels that include the symbol, e.g. `Analyze CNQ.TO`.
- Loading states should use `aria-busy` where appropriate.
- Recommendation and confidence badges cannot rely on color alone; include text labels.
- Error messages should be announced near the relevant symbol row/panel.
- The layout must remain usable on mobile by switching from dense table to stacked cards or allowing horizontal scroll with clear affordance.

## 12. Risks and Mitigations

| Risk | Impact | Mitigation |
|---|---:|---|
| Yahoo screener schema changes or throttles | Medium | Keep mapping isolated in adapter, validate response defensively, show stable API errors. |
| Analysis rate limit makes repeated row analysis frustrating | Medium | Make analysis explicit per symbol, show rate-limit errors clearly, consider queued/batch endpoint later. |
| Users misread advice as guaranteed trading instruction | High | Prominent disclaimer, warnings, no order action in MVP, use “analysis”/“considerations” language. |
| Region expansion is assumed but unsupported | Medium | Validate only `CA` in MVP and design endpoint enum for future regions. |
| UI duplicates too much Analysis page logic | Medium | Reuse `AnalysisResultCard` or extract narrow reusable render components only where clean. |
| Screener page becomes slow if every row auto-analyzes | High | Do not auto-run analysis for all rows in MVP. Analyze on demand. |

## 13. Open Questions

- Should `Screener` be a top-level sidebar item or a tab inside `Markets`?
- Should the MVP allow only Canada, or expose a disabled/future region selector?
- Should analysis results be inline expandable rows, a right-side panel, or a modal?
- Should users be able to add screener symbols to watchlists from this page in MVP?
- Is the current `POST /api/v1/analysis/analyze` 10/minute rate limit acceptable for the screener workflow?
- Should the route require the same authenticated dashboard access as watchlists/analysis, or be available with API keys too?

## 14. Dependency Graph

```mermaid
flowchart TD
    A[Validate screener API contract] --> B[Market screener route]
    B --> C[Screener page data loading]
    C --> D[Most-active table]
    D --> E[Per-symbol analyze action]
    E --> F[Inline advice panel]
    F --> G[Polish accessibility and responsive states]
    B --> H[Route tests]
    E --> I[Analysis integration tests/manual verification]
```

## 15. Phased Task Plan

### Phase 1 — API foundation

- Define validated screener request/response contracts.
- Add `GET /api/v1/market/screener` using the existing market-data service.
- Add route tests and keep Yahoo adapter behavior covered.

### Phase 2 — Dashboard UI slice

- Add `/screener` dashboard route and sidebar item.
- Build a client screener page that loads Canada most-active stocks by default.
- Render rows with accessible loading, empty, refresh, and provider-error states.

### Phase 3 — Analysis integration

- Add per-row `Analyze` actions using existing `POST /api/v1/analysis/analyze`.
- Render recommended trading advice inline or in a panel.
- Handle rate-limit and provider errors per symbol.

### Phase 4 — Polish and verification

- Add responsive behavior, accessibility pass, and final copy/disclaimers.
- Run focused tests, type-check, and manual verification.
- Document any provider/rate-limit limitations discovered during implementation.

## 16. Definition of Done

- `/screener` is reachable from the dashboard navigation.
- The page defaults to Canada most-active stocks.
- The screener data is fetched through an internal API route, not directly from the browser to Yahoo.
- Unsupported screens/regions/limits are rejected server-side.
- Each symbol can run analysis independently.
- Analysis advice includes recommendation, confidence, summary, entry/risk considerations, warnings, and disclaimer.
- The feature has route/service test coverage for the new API behavior.
- Type-check passes.
- The UI handles loading, empty, error, and responsive states.
