# Todo: Dashboard Most-Active Screener with Per-Symbol Trading Advice

> Source of truth: `tasks/dashboard-screener-plan.md`. Preserve the existing trading-engine plan in `tasks/plan.md` and `tasks/todo.md` unless the user explicitly asks to replace it.

## Phase 1 — API foundation

### Task 1: Define screener API contract

**Description:** Add validation and TypeScript contract definitions for the dashboard screener request/response. MVP supports only the Canada most-active screen.

**Acceptance criteria:**

- [ ] `screen` defaults to `most_active` and rejects unsupported values.
- [ ] `region` defaults to `CA` and rejects unsupported values.
- [ ] `limit` defaults to `25` and is constrained to `1..100` server-side.
- [ ] Response contract includes `screen`, `region`, `generatedAt`, `items`, and provider metadata.

**Verification:**

- [ ] Contract/schema tests cover valid defaults and invalid inputs.
- [ ] `pnpm --filter web type-check` passes.

**Dependencies:** None

**Files likely touched:**

- `apps/web/lib/validations/market.ts` or a new focused validation file
- `apps/web/lib/market-data/types.ts`

**Estimated scope:** Small: 1-2 files

---

### Task 2: Add authenticated screener route

**Description:** Add `GET /api/v1/market/screener` that validates query params, authenticates the dashboard user, rate-limits access, and calls the existing Canada most-active market-data service.

**Acceptance criteria:**

- [ ] `GET /api/v1/market/screener` returns Canada most-active stocks by default.
- [ ] The route uses `marketDataService.getMostActiveSymbols(limit)` or a thin region-aware wrapper.
- [ ] Provider failures return a stable API error without leaking raw provider details.
- [ ] Response includes provider metadata/disclaimer.

**Verification:**

- [ ] Route tests cover default success, custom limit, auth failure, invalid query, and provider failure.
- [ ] `pnpm --filter web test -- screener` passes once the test filename exists.

**Dependencies:** Task 1

**Files likely touched:**

- `apps/web/app/api/v1/market/screener/route.ts`
- `apps/web/app/api/v1/market/screener/route.test.ts`
- `apps/web/lib/market-data/market-data-service.ts` only if adding a wrapper

**Estimated scope:** Medium: 3 files

---

### Checkpoint A — Screener API ready

- [ ] Screener route is contract-validated.
- [ ] Canada most-active data loads through the internal API.
- [ ] Route tests pass.
- [ ] Type-check passes.

## Phase 2 — Dashboard screener UI

### Task 3: Add `/screener` route and sidebar entry

**Description:** Create a dedicated dashboard screener page and make it reachable from the sidebar near `Markets` and `Analysis`.

**Acceptance criteria:**

- [ ] `/screener` renders inside the dashboard layout.
- [ ] Sidebar includes `Screener` with an appropriate icon and active state.
- [ ] Existing `Markets` and `Analysis` routes remain unchanged.

**Verification:**

- [ ] Manual check: clicking `Screener` in sidebar opens `/screener`.
- [ ] `pnpm --filter web type-check` passes.

**Dependencies:** None; can run in parallel with Tasks 1-2 if API contract is agreed.

**Files likely touched:**

- `apps/web/app/(dashboard)/screener/page.tsx`
- `apps/web/components/layout/Sidebar.tsx`

**Estimated scope:** Small: 2 files

---

### Task 4: Build screener client data loading shell

**Description:** Add the client component that fetches `GET /api/v1/market/screener`, exposes limit selection, refreshes data, and renders loading/empty/error states.

**Acceptance criteria:**

- [ ] Page fetches `/api/v1/market/screener?screen=most_active&region=CA&limit=25` by default.
- [ ] Limit selector supports `10`, `25`, `50`, and `100`.
- [ ] Manual refresh reloads the screener without a full page navigation.
- [ ] Loading, empty, and provider-error states are visible and accessible.

**Verification:**

- [ ] Manual check: default load, limit change, refresh, error state with mocked/network failure if practical.
- [ ] `pnpm --filter web type-check` passes.

**Dependencies:** Task 2 for live API integration; can use a temporary typed mock only during development and remove it before completion.

**Files likely touched:**

- `apps/web/components/screener/ScreenerPageClient.tsx`
- `apps/web/app/(dashboard)/screener/page.tsx`

**Estimated scope:** Medium: 2-3 files

---

### Task 5: Render most-active table/card list

**Description:** Present screener items in a responsive table or card list with row-level actions and accessible labels.

**Acceptance criteria:**

- [ ] Each row shows symbol, company name, exchange, quote type, volume, regular market price, and currency.
- [ ] Symbol links to `/markets/[symbol]`.
- [ ] Each row has an `Analyze` action with an accessible label such as `Analyze CNQ.TO`.
- [ ] Layout is usable on narrow screens.

**Verification:**

- [ ] Manual check: rows render correctly with real or fixture data.
- [ ] Manual check: keyboard navigation reaches links and buttons in logical order.
- [ ] `pnpm --filter web type-check` passes.

**Dependencies:** Task 4

**Files likely touched:**

- `apps/web/components/screener/MostActiveScreenerTable.tsx`
- `apps/web/components/screener/ScreenerPageClient.tsx`

**Estimated scope:** Medium: 2 files

---

### Checkpoint B — Screener list usable

- [ ] `/screener` loads Canada most-active stocks by default.
- [ ] Limit and refresh controls work.
- [ ] Rows are readable and accessible.
- [ ] No analysis integration yet required at this checkpoint.

## Phase 3 — Per-symbol trading advice

### Task 6: Wire per-symbol Analyze actions

**Description:** Connect each row’s `Analyze` button to the existing `POST /api/v1/analysis/analyze` endpoint using the default request shape for screener analysis.

**Acceptance criteria:**

- [ ] Clicking `Analyze` sends `{ symbol, range: "1mo", interval: "5m" }`.
- [ ] Analysis loading state is tracked per symbol.
- [ ] One symbol analysis does not block interaction with other rows.
- [ ] Rate-limit and API errors are shown near the relevant symbol or in the analysis panel.

**Verification:**

- [ ] Manual check: analyze one symbol and confirm request/response behavior.
- [ ] Manual check: failed analysis leaves screener rows usable.
- [ ] Existing analysis route tests still pass.

**Dependencies:** Task 5

**Files likely touched:**

- `apps/web/components/screener/ScreenerPageClient.tsx`
- `apps/web/components/screener/MostActiveScreenerTable.tsx`

**Estimated scope:** Medium: 2 files

---

### Task 7: Render recommended trading advice

**Description:** Display the analysis result inline, in an expandable row, or in a side panel using existing analysis response fields and disclaimer language.

**Acceptance criteria:**

- [ ] Advice view shows recommendation and confidence badges with text labels.
- [ ] Summary, technical setup, entry considerations, risk management, warnings, key levels, and disclaimer are visible.
- [ ] The view shows data context such as bars used/latest bar when useful.
- [ ] The copy frames output as analysis/decision support, not guaranteed financial advice.

**Verification:**

- [ ] Manual check: bullish/bearish/neutral/watch results render without layout breakage.
- [ ] Manual check: warnings and disclaimer are visible.
- [ ] `pnpm --filter web type-check` passes.

**Dependencies:** Task 6

**Files likely touched:**

- `apps/web/components/screener/ScreenerAnalysisPanel.tsx`
- `apps/web/components/screener/ScreenerPageClient.tsx`
- Possibly `apps/web/components/analysis/AnalysisResultCard.tsx` only if extracting reusable rendering is cleaner than duplication

**Estimated scope:** Medium: 2-3 files

---

### Checkpoint C — End-to-end screener advice flow

- [ ] User can load `/screener`.
- [ ] User can view Canada most-active rows.
- [ ] User can analyze a row and see recommended trading advice.
- [ ] Analysis failures are isolated to the affected symbol.
- [ ] No trade/order action is available from the screener.

## Phase 4 — Polish, tests, and release readiness

### Task 8: Add focused UI and regression tests where supported

**Description:** Add practical coverage for the new screener UI behavior using the project’s available test setup. If component testing is not established, add route/service tests and document manual UI verification instead.

**Acceptance criteria:**

- [ ] Screener route tests cover success and validation paths.
- [ ] Market-data service/adapter test coverage for Canada most-active remains intact.
- [ ] UI behavior is covered by tests if a React component test harness exists.
- [ ] Manual verification checklist is recorded if component tests are deferred.

**Verification:**

- [ ] `pnpm --filter web test -- market-data` passes.
- [ ] `pnpm --filter web test -- screener` passes once tests exist.

**Dependencies:** Tasks 1-7

**Files likely touched:**

- `apps/web/app/api/v1/market/screener/route.test.ts`
- Possible component test files under `apps/web/components/screener`

**Estimated scope:** Small-Medium: 1-3 files

---

### Task 9: Accessibility and responsive polish

**Description:** Finalize keyboard, screen-reader, and mobile behavior for the screener and advice panel.

**Acceptance criteria:**

- [ ] Buttons and links have symbol-specific accessible labels.
- [ ] Loading and error states are announced near the relevant content.
- [ ] Badges include text and do not rely on color alone.
- [ ] Mobile/narrow layout remains readable and usable.

**Verification:**

- [ ] Manual keyboard-only navigation check.
- [ ] Manual narrow viewport check.
- [ ] `pnpm --filter web lint` passes if lint is configured.

**Dependencies:** Task 7

**Files likely touched:**

- `apps/web/components/screener/MostActiveScreenerTable.tsx`
- `apps/web/components/screener/ScreenerAnalysisPanel.tsx`
- `apps/web/components/screener/ScreenerPageClient.tsx`

**Estimated scope:** Small: 2-3 files

---

### Task 10: Final verification and release notes

**Description:** Run final checks and summarize provider limitations, rate limits, and non-goals for review.

**Acceptance criteria:**

- [ ] Focused tests pass.
- [ ] Type-check passes.
- [ ] Manual end-to-end flow is verified.
- [ ] Known limitations are documented for the reviewer/user.

**Verification:**

- [ ] `pnpm --filter web test -- market-data`
- [ ] `pnpm --filter web test -- screener`
- [ ] `pnpm --filter web test -- analysis`
- [ ] `pnpm --filter web type-check`
- [ ] `pnpm --filter web lint`

**Dependencies:** Tasks 1-9

**Files likely touched:**

- `tasks/dashboard-screener-plan.md` only if the plan needs updates after implementation findings
- Release notes or README only if the user requests documentation updates

**Estimated scope:** Small: verification/documentation only

## Parallelization opportunities

- Tasks 1-2 and Task 3 can be done in parallel after agreeing on `/screener` as the route.
- Task 8 route tests can start after Task 2, while UI work continues separately.
- Accessibility polish should wait until the UI shape in Tasks 5-7 stabilizes.

## Implementation guardrails

- Do not auto-run analysis for every screener row in MVP.
- Do not add order placement from the screener.
- Do not call Yahoo Finance directly from client components.
- Do not broaden region support beyond validated adapter support.
- Do not overwrite the existing trading-engine task files unless explicitly requested.
