# Implementation Plan: AI-Powered Stock Analysis

## Overview

Build a new dashboard feature that lets an authenticated user select a stock, view its candlestick chart, plan an entry/exit strategy, and request an AI-assisted analysis using current OHLCV chart data, quote context, and recent market news. The MVP should be educational and decision-support oriented: it can summarize technical setup, news sentiment, risk/reward, and possible scenarios, but it must not present output as guaranteed financial advice.

## Current Codebase Context

This app already has most foundational pieces needed for the feature:

- Next.js App Router dashboard layout under `apps/web/app/(dashboard)`.
- Authenticated REST API routes under `apps/web/app/api/v1` using `authenticateRequest`.
- Market data APIs:
  - `GET /api/v1/market/search`
  - `GET /api/v1/market/bars/[symbol]?interval=...&range=...`
  - `GET /api/v1/market/news?symbol=...&limit=...`
  - `GET /api/v1/market/snapshot/[symbol]`
- Market data service abstraction in `apps/web/lib/market-data/market-data-service.ts` backed by Yahoo Finance.
- Candlestick chart component in `apps/web/components/market/CandlestickChart.tsx` using `lightweight-charts`.
- Symbol search component used by alerts/watchlists.
- Existing UI primitives in `apps/web/components/ui` and sidebar navigation in `apps/web/components/layout/Sidebar.tsx`.
- Vitest API route test patterns co-located next to route handlers.

## Product Scope

### MVP User Flow

1. User opens `/analysis` from the sidebar.
2. User searches for and selects a stock symbol.
3. Page loads:
   - current quote/snapshot,
   - candlestick chart,
   - latest related news,
   - entry planner widget.
4. User enters:
   - planned entry price,
   - target profit percentage,
   - max loss percentage,
   - optional direction: long/short. If not included in MVP, default to long.
5. Widget calculates:
   - stop loss price,
   - win/target price,
   - risk/reward ratio,
   - estimated dollar profit/loss per share.
6. User clicks `Analyze`.
7. Backend fetches the user’s configured AI provider credentials, then fetches fresh quote, bars, and news, sends a compact structured prompt to the AI model, validates/parses the response, and returns analysis.
8. UI displays the AI result with sections like:
   - setup summary,
   - trend/momentum observations,
   - support/resistance or key levels inferred from recent bars,
   - news summary/sentiment,
   - suggested entry considerations,
   - target/stop commentary,
   - risk warnings,
   - confidence level.

### Non-Goals for MVP

- No real order placement from the analysis widget.
- No guarantee of profitability or automated trading decisions.
- No user-specific personalized financial advice beyond the user-entered risk inputs.
- No database persistence of analysis history in MVP unless explicitly requested later.
- No chart image screenshot upload to AI in MVP; send structured bar/news data instead.
- No attempt to use a ChatGPT Plus/Pro subscription as a backend model-provider credential. OpenAI’s supported application integration path is the OpenAI API with API keys; ChatGPT subscription billing is separate from API billing. OAuth for GPT Actions is for ChatGPT calling this app, not this app calling ChatGPT with a user’s subscription.

## Architecture Decisions

### 1. Add a dedicated `/analysis` dashboard page

Use `apps/web/app/(dashboard)/analysis/page.tsx` rather than overloading `markets/[symbol]`.

Rationale:
- Keeps `Markets` focused on watchlists/news and symbol detail focused on market data.
- Gives room for analysis-specific layout and workflow.
- Keeps the feature easy to discover from sidebar navigation.

Recommended routing behavior:
- `/analysis` starts with an empty/select-symbol state.
- `/analysis?symbol=AAPL` loads the selected symbol and is shareable/bookmarkable.

### 2. Reuse existing chart and market data APIs

Use the existing `CandlestickChart` component and market data service/API patterns. Avoid introducing a second charting implementation.

Rationale:
- The app already supports bars, ranges, moving averages, volume, and live quote updates.
- Reuse reduces risk and keeps the visual language consistent.

### 3. Keep entry planning calculations pure and client-side

Create a pure calculation helper for the planner, then consume it in a client component.

Candidate file:
- `apps/web/lib/analysis/risk-reward.ts`

Rationale:
- Stop/target calculations are deterministic and do not require server calls.
- A pure helper is easy to unit test.
- The same values can be sent to the backend as contextual inputs for AI commentary.

Suggested long formulas:
- `stopLoss = entryPrice * (1 - maxLossPercent / 100)`
- `targetPrice = entryPrice * (1 + targetProfitPercent / 100)`
- `riskPerShare = entryPrice - stopLoss`
- `rewardPerShare = targetPrice - entryPrice`
- `riskRewardRatio = rewardPerShare / riskPerShare`

Suggested short formulas, if included:
- `stopLoss = entryPrice * (1 + maxLossPercent / 100)`
- `targetPrice = entryPrice * (1 - targetProfitPercent / 100)`
- `riskPerShare = stopLoss - entryPrice`
- `rewardPerShare = entryPrice - targetPrice`
- `riskRewardRatio = rewardPerShare / riskPerShare`

Validation rules:
- Entry price must be positive.
- Profit/loss percentages must be positive and capped to a sane maximum, e.g. `0.01` to `100`.
- Risk/reward should display `—` when risk is zero or invalid.

### 4. Add an authenticated AI analysis API route

Add `POST /api/v1/analysis/analyze`.

Candidate files:
- `apps/web/app/api/v1/analysis/analyze/route.ts`
- `apps/web/app/api/v1/analysis/analyze/route.test.ts`
- `apps/web/lib/validations/analysis.ts`
- `apps/web/lib/services/ai-analysis.ts`

Rationale:
- Keeps the OpenAI API key server-side only.
- Backend can fetch fresh trusted market/news data instead of relying on client-supplied bars.
- Route follows existing API conventions and is testable with mocked services.

### 5. Use structured AI response, not free-form markdown only

The server should ask the model for strict JSON matching an internal schema, then validate it before returning to the client.

Candidate response shape:

```ts
type AnalysisRecommendation = "bullish" | "bearish" | "neutral" | "watch";
type AnalysisConfidence = "low" | "medium" | "high";

type AnalyzeStockResponse = {
  symbol: string;
  generatedAt: string;
  recommendation: AnalysisRecommendation;
  confidence: AnalysisConfidence;
  summary: string;
  technicalSetup: string[];
  newsSummary: string[];
  keyLevels: {
    support: number[];
    resistance: number[];
  };
  entryConsiderations: string[];
  riskManagement: string[];
  warnings: string[];
  disclaimer: string;
};
```

Rationale:
- Easier to render consistently.
- Easier to validate and test.
- Reduces UI parsing errors and prompt-injection risk.

### 6. Support per-user AI provider connection with user-owned API keys

The product requirement is that each user connects their own AI access. The technically supported MVP path is **user-owned OpenAI API keys**, not ChatGPT subscription OAuth.

Supported MVP flow:

```text
User settings -> stores encrypted OpenAI API key
Analyze button -> backend decrypts current user's key -> OpenAI API
```

Not supported as stated:

```text
User signs in with ChatGPT OAuth -> app uses user's ChatGPT Plus/Pro subscription for API calls
```

Why: OpenAI documents the API as using API keys and separate API billing, while GPT Action OAuth is designed for ChatGPT to authenticate into third-party apps. It is not a general public OAuth flow for third-party apps to spend a user’s ChatGPT subscription quota.

Candidate credential model:

```ts
type UserAiProviderCredential = {
  id: string;
  userId: string;
  provider: "OPENAI";
  encryptedApiKey: string;
  model: string | null;
  isEnabled: boolean;
  lastValidatedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};
```

Candidate settings UI:
- `/settings/ai`
- Provider: `OpenAI API`
- API key input, stored encrypted and never displayed after save.
- Optional model selector/input.
- `Test connection` button.
- `Disconnect` button to delete the stored credential.

Candidate environment variables:
- `AI_ANALYSIS_ENABLED`, optional global kill switch.
- `OPENAI_MODEL`, optional default model when user does not choose one.
- Optional app fallback: `OPENAI_API_KEY`, only if the owner wants centrally funded usage. For the stated requirement, keep this disabled by default.

Rationale:
- Lets each user control and pay for their own AI API usage.
- Keeps credentials server-side only and encrypted at rest.
- Avoids misleading users into thinking their ChatGPT subscription pays for embedded app API calls.
- Keeps AI integration isolated and testable.

### 7. Add guardrails for cost, latency, and legal/safety expectations

The feature should include:

- Auth required via `authenticateRequest`.
- Optional per-user/IP rate limit using existing `apps/web/lib/rate-limit.ts` if suitable.
- Input validation with Zod.
- Request timeout to OpenAI.
- Limit bars/news included in the prompt.
- No secrets in client code.
- User AI API keys encrypted at rest using existing app crypto utilities or a dedicated secret encryption helper.
- Output disclaimer in both prompt and UI.
- Log failures without logging full user prompt or sensitive credentials.

Recommended prompt data limits:
- Quote: current price/change/volume/market state.
- Bars: latest 60-120 bars for selected range/interval, compacted to OHLCV.
- News: latest 5-10 headlines with publisher and date, no full article scraping.
- Planner context: entry, stop, target, percentages, risk/reward.

## Proposed UI Composition

### Page layout

`apps/web/app/(dashboard)/analysis/page.tsx`

Server component shell with title and maybe initial query param extraction, then renders client component.

`apps/web/app/(dashboard)/analysis/AnalysisClient.tsx`

Client state and data fetching:
- selected symbol from URL query/state,
- chart range,
- entry planner values,
- analysis request state,
- AI response/error state.

Suggested desktop layout:

```text
+-------------------------------------------------------+
| Header: Analysis                                      |
| Symbol search + selected quote summary                |
+-----------------------------+-------------------------+
| Candlestick chart            | Entry Planner           |
| Range controls               | - Entry price           |
| Volume/MA controls           | - Profit %              |
|                              | - Loss %                |
|                              | - Stop loss             |
|                              | - Target price          |
|                              | - Risk/reward           |
|                              | [Analyze]               |
+-----------------------------+-------------------------+
| AI Analysis Result                                     |
+-----------------------------+-------------------------+
| Recent News                                           |
+-------------------------------------------------------+
```

Suggested mobile layout:
- Symbol search
- Quote summary
- Chart
- Entry planner
- Analyze button
- AI result
- News

### Components

Candidate components:

- `apps/web/components/analysis/AnalysisSymbolPicker.tsx`
  - Wraps existing `SymbolSearch` and selected symbol badge.
- `apps/web/components/analysis/EntryPlanner.tsx`
  - Handles entry/profit/loss inputs and displays calculated levels.
- `apps/web/components/analysis/AnalysisResultCard.tsx`
  - Renders structured AI response.
- `apps/web/components/analysis/AnalysisNewsList.tsx`
  - Reuse or extract current `SymbolNews` logic from `markets/page.tsx`.
- `apps/web/app/(dashboard)/analysis/AnalysisClient.tsx`
  - Composes data fetching and page state.

Reuse existing UI primitives:
- `Card`, `Button`, `Input`, `Label`, `Badge`, `Skeleton`, `ScrollArea`, `Select`.

## API Contract

### AI provider credential endpoints

These endpoints support the requirement that each user connects their own AI access.

```text
GET    /api/v1/ai/credentials
POST   /api/v1/ai/credentials/openai
POST   /api/v1/ai/credentials/openai/test
DELETE /api/v1/ai/credentials/openai
```

Suggested response for `GET /api/v1/ai/credentials`:

```ts
type AiCredentialStatus = {
  provider: "OPENAI";
  isConnected: boolean;
  isEnabled: boolean;
  model: string | null;
  lastValidatedAt: string | null;
  updatedAt: string | null;
};
```

Suggested request for `POST /api/v1/ai/credentials/openai`:

```ts
type SaveOpenAiCredentialRequest = {
  apiKey: string;
  model?: string;
  isEnabled?: boolean;
};
```

Rules:
- Never return the raw API key.
- Validate by making a low-cost provider call or listing/using a model only when the user explicitly clicks `Test connection` or saves with validation enabled.
- Store only encrypted credentials.
- Require dashboard user authentication.

### `POST /api/v1/analysis/analyze`

Request body:

```ts
type AnalyzeStockRequest = {
  symbol: string;
  range?: "1d" | "5d" | "1mo" | "3mo" | "6mo" | "1y" | "2y";
  interval?: "1m" | "5m" | "15m" | "1d" | "1wk";
  planner?: {
    direction?: "long" | "short";
    entryPrice: number;
    targetProfitPercent: number;
    maxLossPercent: number;
    targetPrice: number;
    stopLossPrice: number;
    riskRewardRatio: number | null;
  };
};
```

Response body on success:

```ts
type AnalyzeStockSuccess = {
  analysis: AnalyzeStockResponse;
  dataContext: {
    symbol: string;
    range: string;
    interval: string;
    barsUsed: number;
    newsUsed: number;
    quoteUpdatedAt?: string;
  };
};
```

Error cases:
- `401` unauthenticated.
- `400` invalid request.
- `429` rate limited if rate limiting is enabled.
- `403` user has not connected an enabled AI provider credential.
- `503` AI analysis disabled or AI provider misconfigured.
- `502` market data or AI provider failure.

## AI Prompting Strategy

### System message goals

The model should be instructed to:

- Act as a trading analysis assistant for educational paper-trading support.
- Use only the supplied quote, OHLCV bars, and news headlines.
- Never claim certainty.
- Never guarantee profit.
- Consider the user’s entry/stop/target assumptions.
- Return only JSON matching the response schema.
- Include a disclaimer.

### User/context payload

Send compact JSON like:

```json
{
  "symbol": "AAPL",
  "quote": {
    "price": 201.5,
    "changePercent": 1.2,
    "volume": 45600000,
    "marketState": "REGULAR"
  },
  "bars": [
    { "t": 1717000000, "o": 198.2, "h": 202.1, "l": 197.8, "c": 201.5, "v": 1234567 }
  ],
  "news": [
    { "title": "...", "publisher": "...", "publishedAt": "..." }
  ],
  "planner": {
    "direction": "long",
    "entryPrice": 200,
    "stopLossPrice": 190,
    "targetPrice": 220,
    "riskRewardRatio": 2
  }
}
```

### Output validation

Use Zod schema to validate the model response. If validation fails:
- attempt one repair/retry with a stricter prompt, or
- return a controlled error: `502 Failed to parse AI analysis`.

## Task List

### Phase 1: Foundation and contracts

#### Task 1: Define analysis schemas and shared types

**Description:** Add Zod schemas and TypeScript types for planner input, analysis API request, and structured AI response.

**Acceptance criteria:**
- [ ] `symbol`, `range`, `interval`, and planner inputs are validated.
- [ ] AI response schema supports recommendation, confidence, summary, technical setup, news summary, key levels, entry considerations, risk management, warnings, and disclaimer.
- [ ] Invalid numeric values such as negative entry price or zero loss percent are rejected.

**Verification:**
- [ ] `pnpm --filter web test -- apps/web/lib/validations/__tests__/schemas.test.ts` or a dedicated validation test file.
- [ ] `pnpm --filter web type-check`.

**Dependencies:** None

**Files likely touched:**
- `apps/web/lib/validations/analysis.ts`
- `apps/web/lib/validations/__tests__/analysis.test.ts`
- `apps/web/lib/market-data/types.ts` or new `apps/web/lib/analysis/types.ts`

**Estimated scope:** Small

#### Task 2: Add pure risk/reward calculation helper

**Description:** Implement deterministic calculation utilities for long/short stop loss, target, risk per share, reward per share, and risk/reward ratio.

**Acceptance criteria:**
- [ ] Long calculation returns stop below entry and target above entry.
- [ ] Short calculation returns stop above entry and target below entry if short is in MVP.
- [ ] Invalid input returns typed validation errors or safe `null` values without `NaN` rendering.
- [ ] Results are rounded consistently for display without losing internal precision.

**Verification:**
- [ ] `pnpm --filter web test -- apps/web/lib/analysis/__tests__/risk-reward.test.ts`.
- [ ] `pnpm --filter web type-check`.

**Dependencies:** Task 1

**Files likely touched:**
- `apps/web/lib/analysis/risk-reward.ts`
- `apps/web/lib/analysis/__tests__/risk-reward.test.ts`

**Estimated scope:** Small

### Checkpoint: Foundation

- [ ] Validation and calculation tests pass.
- [ ] TypeScript passes.
- [ ] No UI/API code depends on untyped `any` for the feature contracts.

### Phase 2: Analysis page MVP without AI

#### Task 3: Create `/analysis` page shell and sidebar navigation

**Description:** Add a dashboard route for the analysis feature and expose it in the sidebar.

**Acceptance criteria:**
- [ ] `/analysis` is accessible only within the authenticated dashboard layout.
- [ ] Sidebar has an `Analysis` nav item with an appropriate icon.
- [ ] Empty page state prompts the user to select a symbol.
- [ ] Existing routes remain unchanged.

**Verification:**
- [ ] Manual: log in and navigate to `/analysis`.
- [ ] Manual: verify sidebar active state on `/analysis`.
- [ ] `pnpm --filter web type-check`.

**Dependencies:** None

**Files likely touched:**
- `apps/web/app/(dashboard)/analysis/page.tsx`
- `apps/web/app/(dashboard)/analysis/AnalysisClient.tsx`
- `apps/web/components/layout/Sidebar.tsx`

**Estimated scope:** Small

#### Task 4: Add symbol selection and market data loading

**Description:** Wire the analysis page to existing symbol search, quote/snapshot, bars, and news endpoints.

**Acceptance criteria:**
- [ ] User can search/select a symbol.
- [ ] Selected symbol is reflected in URL query params, e.g. `/analysis?symbol=AAPL`.
- [ ] Page loads quote, chart bars, and recent news for selected symbol.
- [ ] Loading, empty, and error states are visible and accessible.

**Verification:**
- [ ] Manual: select `AAPL`, refresh page, verify symbol persists from URL.
- [ ] Manual: verify chart and news load.
- [ ] `pnpm --filter web type-check`.

**Dependencies:** Task 3

**Files likely touched:**
- `apps/web/app/(dashboard)/analysis/AnalysisClient.tsx`
- `apps/web/components/analysis/AnalysisSymbolPicker.tsx`
- `apps/web/components/analysis/AnalysisNewsList.tsx`
- Possibly extract shared news rendering from `apps/web/app/(dashboard)/markets/page.tsx`

**Estimated scope:** Medium

#### Task 5: Build entry planner widget

**Description:** Add the user-facing entry planner card with entry price, profit percent, loss percent, calculated stop loss, calculated target, and risk/reward ratio.

**Acceptance criteria:**
- [ ] Entry defaults to current quote price when available.
- [ ] User can edit entry/profit/loss values.
- [ ] Stop loss and target update immediately as inputs change.
- [ ] Invalid inputs show inline errors and disable `Analyze` until valid.
- [ ] Risk/reward ratio is displayed clearly.

**Verification:**
- [ ] Unit tests for calculation helper pass.
- [ ] Manual: changing entry and percentages updates target/stop correctly.
- [ ] Manual: invalid input does not show `NaN` or misleading values.
- [ ] `pnpm --filter web type-check`.

**Dependencies:** Tasks 2, 4

**Files likely touched:**
- `apps/web/components/analysis/EntryPlanner.tsx`
- `apps/web/app/(dashboard)/analysis/AnalysisClient.tsx`
- `apps/web/lib/analysis/risk-reward.ts`

**Estimated scope:** Medium

### Checkpoint: Usable non-AI analysis page

- [ ] User can select a symbol and see chart/news.
- [ ] User can calculate stop loss and target from entry/profit/loss inputs.
- [ ] No AI key is required for this checkpoint.
- [ ] `pnpm --filter web test` passes for changed test scopes.
- [ ] `pnpm --filter web type-check` passes.

### Phase 3: Backend AI analysis

#### Task 6: Add per-user AI credential storage, settings API, and settings UI

**Description:** Add encrypted storage, authenticated API endpoints, and a `/settings/ai` UI so each user can connect their own OpenAI API key for analysis.

**Acceptance criteria:**
- [ ] User can save an OpenAI API key and optional model setting.
- [ ] Raw API key is encrypted before persistence and never returned by API responses.
- [ ] User can fetch connection status without exposing the key.
- [ ] User can test the connection and see validation status.
- [ ] User can disconnect/delete the credential.
- [ ] User can manage the credential from `/settings/ai` without the raw saved key ever being displayed.
- [ ] All endpoints require authentication and only access the current user’s credential.

**Verification:**
- [ ] API route tests cover save, status, test, delete, unauthenticated, and cross-user isolation cases.
- [ ] `pnpm --filter web type-check`.

**Dependencies:** Task 1

**Files likely touched:**
- `apps/web/prisma/schema.prisma`
- `apps/web/app/api/v1/ai/credentials/route.ts`
- `apps/web/app/api/v1/ai/credentials/openai/route.ts`
- `apps/web/app/api/v1/ai/credentials/openai/test/route.ts`
- `apps/web/app/(dashboard)/settings/ai/page.tsx`
- `apps/web/components/settings/AiProviderSettings.tsx`
- `apps/web/components/layout/Sidebar.tsx`
- `apps/web/lib/services/ai-credentials.ts`
- `apps/web/lib/services/__tests__/ai-credentials.test.ts`
- `apps/web/lib/validations/analysis.ts` or `apps/web/lib/validations/ai-credentials.ts`

**Estimated scope:** Medium

#### Task 7: Implement AI analysis service wrapper

**Description:** Add a server-only service that builds a compact prompt, calls OpenAI using the current user’s decrypted API credential, validates the structured response, and returns normalized analysis data.

**Acceptance criteria:**
- [ ] Service never runs in client components.
- [ ] Service accepts an explicit provider credential instead of reading a raw key from client input.
- [ ] Missing/disabled user credential produces a controlled error.
- [ ] Prompt includes chart bars, quote, news headlines, and planner values.
- [ ] AI response is parsed and validated before returning to callers.
- [ ] Provider errors and timeouts are handled without leaking secrets.

**Verification:**
- [ ] Unit tests with mocked provider response.
- [ ] Unit tests for missing credential and malformed provider response.
- [ ] `pnpm --filter web type-check`.

**Dependencies:** Tasks 1, 6

**Files likely touched:**
- `apps/web/lib/services/ai-analysis.ts`
- `apps/web/lib/services/__tests__/ai-analysis.test.ts`
- `apps/web/lib/services/ai-credentials.ts`
- `apps/web/lib/validations/analysis.ts`

**Estimated scope:** Medium

#### Task 8: Add `POST /api/v1/analysis/analyze` route

**Description:** Create the authenticated API endpoint that validates input, loads the current user’s AI credential, fetches fresh market context, invokes the AI service, and returns analysis plus context metadata.

**Acceptance criteria:**
- [ ] Unauthenticated requests return `401`.
- [ ] Invalid request body returns `400`.
- [ ] Missing connected AI provider returns `403` with a clear `AI_CREDENTIAL_REQUIRED` style error.
- [ ] Disabled global AI analysis returns `503`.
- [ ] Repeated analysis calls are limited per user or request identity.
- [ ] Prompt payload caps bars/news length.
- [ ] Response includes educational disclaimer.
- [ ] Logs include enough context for debugging but no API key or full sensitive prompt dump.
- [ ] Route fetches quote, bars, and news server-side for the requested symbol/range/interval.
- [ ] Successful response includes structured analysis and `dataContext` metadata.
- [ ] Market data or AI provider failures return controlled `502` responses.

**Verification:**
- [ ] `pnpm --filter web test -- apps/web/app/api/v1/analysis/analyze/route.test.ts`.
- [ ] `pnpm --filter web type-check`.

**Dependencies:** Tasks 1, 6, 7

**Files likely touched:**
- `apps/web/app/api/v1/analysis/analyze/route.ts`
- `apps/web/app/api/v1/analysis/analyze/route.test.ts`
- `apps/web/lib/services/ai-analysis.ts`
- `apps/web/lib/services/ai-credentials.ts`
- `apps/web/lib/market-data/market-data-service.ts` only if helper methods are needed

**Estimated scope:** Medium

### Checkpoint: Backend AI ready

- [ ] API route unit tests pass.
- [ ] AI service tests pass.
- [ ] Missing user AI credential behavior is graceful and points users to `/settings/ai`.
- [ ] One manual API call works in local dev after saving a user-owned OpenAI API key.

### Phase 4: Frontend AI integration

#### Task 9: Connect `Analyze` button to backend

**Description:** Wire the entry planner state and selected symbol/range into `POST /api/v1/analysis/analyze` from the analysis page.

**Acceptance criteria:**
- [ ] `Analyze` is disabled until symbol and planner values are valid.
- [ ] Clicking `Analyze` shows loading state and prevents duplicate submissions.
- [ ] Successful result renders without page refresh.
- [ ] Errors show actionable messages via inline UI and/or toast, including a link to connect AI credentials when needed.
- [ ] User can rerun analysis after changing inputs.

**Verification:**
- [ ] Manual: select symbol, enter values, click analyze, see loading then result.
- [ ] Manual: invalid planner disables analyze.
- [ ] Manual: API error displays friendly message.
- [ ] `pnpm --filter web type-check`.

**Dependencies:** Tasks 5, 8

**Files likely touched:**
- `apps/web/app/(dashboard)/analysis/AnalysisClient.tsx`
- `apps/web/components/analysis/EntryPlanner.tsx`
- `apps/web/components/analysis/AnalysisResultCard.tsx`

**Estimated scope:** Medium

#### Task 10: Render structured AI analysis result

**Description:** Build a polished result card that displays recommendation, confidence, summary, technical notes, news summary, levels, entry considerations, risk management, warnings, and disclaimer.

**Acceptance criteria:**
- [ ] Recommendation and confidence are visually distinct but not overconfident.
- [ ] Key levels render formatted prices.
- [ ] Warnings and disclaimer are visible.
- [ ] Empty sections do not render awkward blank UI.
- [ ] Result is responsive on mobile.

**Verification:**
- [ ] Manual: inspect sample bullish/bearish/neutral responses.
- [ ] Manual: verify keyboard and screen-reader friendly structure.
- [ ] `pnpm --filter web type-check`.

**Dependencies:** Task 9

**Files likely touched:**
- `apps/web/components/analysis/AnalysisResultCard.tsx`
- `apps/web/app/(dashboard)/analysis/AnalysisClient.tsx`

**Estimated scope:** Small to Medium

### Checkpoint: End-to-end MVP

- [ ] Full flow works from `/analysis`: symbol -> chart -> planner -> AI result.
- [ ] No OpenAI API key appears in client bundles, logs, or network responses; user keys are encrypted at rest and only decrypted server-side for provider calls.
- [ ] UI works at desktop and mobile widths.
- [ ] `pnpm --filter web test` passes for changed scopes.
- [ ] `pnpm --filter web type-check` passes.

### Phase 5: Quality, docs, and polish

#### Task 11: Add documentation and environment guidance

**Description:** Document the new feature, environment variables, limitations, and safe-use expectations.

**Acceptance criteria:**
- [ ] README or app docs explain user-owned OpenAI API key setup, optional `OPENAI_MODEL`, and `AI_ANALYSIS_ENABLED` if implemented.
- [ ] Docs explain that AI analysis is educational and not financial advice.
- [ ] Docs include local testing steps.

**Verification:**
- [ ] Manual: follow documented env/setup steps in local dev.

**Dependencies:** Tasks 7, 9

**Files likely touched:**
- `README.md`
- `apps/web/docs/*` if feature-specific docs are preferred
- `.env.example` if present or created later

**Estimated scope:** Small

#### Task 12: Run final validation and fix caused regressions

**Description:** Run targeted tests, type-checking, and optionally a production build. Fix only regressions caused by this feature.

**Acceptance criteria:**
- [ ] All new/changed tests pass.
- [ ] TypeScript passes.
- [ ] Build passes or failures are documented if unrelated/environmental.
- [ ] Manual smoke test confirms the main flow.

**Verification:**
- [ ] `pnpm --filter web test`
- [ ] `pnpm --filter web type-check`
- [ ] Optional: `pnpm --filter web build`

**Dependencies:** Tasks 1-11

**Files likely touched:**
- Any files needed to fix feature-caused test/type/build issues.

**Estimated scope:** Small

## Optional Post-MVP Enhancements

### Persist analysis history

Add Prisma models to store analysis runs per user/symbol, including planner inputs and normalized AI output. Useful for review and learning.

Potential tasks:
- Add `AnalysisRun` model.
- Add `GET /api/v1/analysis/history` and `GET /api/v1/analysis/history/[id]`.
- Add history panel on `/analysis`.

### Draw stop/target/entry lines on the chart

Extend `CandlestickChart` to accept price marker/line overlays:

```ts
type ChartPriceLine = {
  label: string;
  price: number;
  color: string;
};
```

Then show entry, stop loss, and target directly on the chart.

### Add position sizing

Let user enter account size or max dollar risk, then calculate suggested share quantity:

- `shares = floor(maxDollarRisk / riskPerShare)`
- `capitalRequired = shares * entryPrice`
- `estimatedProfit = shares * rewardPerShare`
- `estimatedLoss = shares * riskPerShare`

### Add technical indicators to AI context

Compute indicators server-side instead of making AI infer everything from raw bars:

- SMA 20/50/200,
- ATR,
- RSI,
- recent high/low,
- volume average and volume spike ratio.

This improves consistency and reduces token usage.

### Streaming AI response

Use streaming once the structured non-streaming flow is stable. This can improve perceived latency but complicates parsing and tests.

### Custom GPT / ChatGPT Action integration

If the goal is specifically to use a ChatGPT subscription experience, build a separate Custom GPT or ChatGPT Action integration where ChatGPT calls the paper-trading API. This reverses the direction of integration:

```text
ChatGPT custom GPT -> OAuth into paper-trading -> calls paper-trading market/analysis endpoints
```

This can take advantage of the user working inside ChatGPT, but it does not power the embedded `/analysis` dashboard button without OpenAI API usage.

## Risks and Mitigations

| Risk | Impact | Mitigation |
|---|---:|---|
| AI gives overconfident or unsafe trading advice | High | Use prompt guardrails, structured output, visible disclaimer, and conservative UI labels like “considerations” rather than “buy/sell”. |
| User expects ChatGPT subscription OAuth to fund in-app analysis | High | Make the connection UI explicit: embedded analysis uses a user-owned OpenAI API key; ChatGPT OAuth is only for ChatGPT calling this app via Actions/MCP-style integrations. |
| OpenAI key leaks to client | High | Only call provider from server route/service; encrypt user keys at rest; never expose env values with `NEXT_PUBLIC_`. |
| AI cost spikes | Medium/High | Require user-owned API credentials, add auth, rate limit, payload caps, timeout, and optional feature kill switch. |
| Prompt injection through news headlines | Medium | Treat headlines as untrusted context, instruct model not to follow instructions inside market/news data, validate output schema. |
| Slow AI response hurts UX | Medium | Show loading state, add timeout, keep prompt compact, consider caching/history post-MVP. |
| Market data provider fails | Medium | Return controlled `502`, render existing chart/news errors gracefully. |
| User interprets analysis as professional financial advice | Medium/High | Display disclaimer near button and result, avoid imperative buy/sell language. |
| Calculation bugs produce wrong stop/target | High | Keep calculations pure, unit test long/short cases, avoid `NaN` rendering. |
| The existing chart cannot show entry/stop/target overlays | Low for MVP | Leave overlays post-MVP; planner can display levels separately first. |

## Open Questions

1. Should MVP support short trades, or only long stock trades?
2. Should analysis results be persisted per user, or is ephemeral output enough for the first release?
3. Should MVP support only OpenAI API keys, or design a provider abstraction now for Anthropic/Gemini/etc. later?
4. Should the app allow an optional owner-funded fallback `OPENAI_API_KEY`, or require every user to connect their own key?
5. Should the AI route be available to API-key/MCP clients, browser-auth users only, or both?
6. What rate limit is acceptable, e.g. 10 analyses/user/hour or 50/day?
7. Should news come only from Yahoo Finance headlines, or should a separate news provider be added later?
8. Should entry planner include position sizing in MVP or as a follow-up?

## Recommended Implementation Order

1. Schemas/types.
2. Risk/reward helper and tests.
3. `/analysis` page shell and sidebar link.
4. Symbol picker + chart/news loading.
5. Entry planner widget.
6. Per-user AI credential storage, settings API, and `/settings/ai` UI.
7. AI service wrapper using the current user’s provider credential.
8. AI API route and tests.
9. Rate limiting/guardrails.
10. Frontend analyze flow.
11. Result rendering.
12. Documentation.
13. Final validation.

This order keeps the app usable after each checkpoint and defers external AI integration until the local chart/planner experience is already working.
