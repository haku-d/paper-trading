# Todo: AI-Powered Stock Analysis

## Phase 1: Foundation and contracts

- [x] Task 1: Define analysis schemas and shared types
  - [x] Add request schema for `POST /api/v1/analysis/analyze`.
  - [x] Add planner schema for entry/profit/loss inputs.
  - [x] Add structured AI response schema.
  - [x] Add validation tests.
  - [x] Verify: `pnpm --filter web test -- apps/web/lib/validations/__tests__/analysis.test.ts`
  - [x] Verify: `pnpm --filter web type-check`

- [x] Task 2: Add pure risk/reward calculation helper
  - [x] Implement long stop/target/risk/reward calculations.
  - [x] Decide and implement short calculations if in MVP.
  - [x] Handle invalid values without `NaN` output.
  - [x] Add unit tests.
  - [x] Verify: `pnpm --filter web test -- apps/web/lib/analysis/__tests__/risk-reward.test.ts`
  - [x] Verify: `pnpm --filter web type-check`

### Checkpoint: Foundation

- [x] Validation tests pass.
- [x] Calculation tests pass.
- [x] TypeScript passes.

## Phase 2: Analysis page MVP without AI

- [x] Task 3: Create `/analysis` page shell and sidebar navigation
  - [x] Add dashboard route at `apps/web/app/(dashboard)/analysis/page.tsx`.
  - [x] Add client component shell.
  - [x] Add `Analysis` item to `Sidebar.tsx`.
  - [x] Add empty/select-symbol state.
  - [ ] Verify manually: navigate to `/analysis` after login.
  - [x] Verify: `pnpm --filter web type-check`

- [x] Task 4: Add symbol selection and market data loading
  - [x] Reuse existing `SymbolSearch`.
  - [x] Sync selected symbol to URL query param.
  - [x] Load quote/snapshot, bars, and news for selected symbol.
  - [x] Render `CandlestickChart` with range controls.
  - [x] Add loading/error/empty states.
  - [ ] Verify manually: `/analysis?symbol=AAPL` loads after refresh.
  - [x] Verify: `pnpm --filter web type-check`

- [x] Task 5: Build entry planner widget
  - [x] Add entry price input defaulting to current quote when available.
  - [x] Add target profit percent input.
  - [x] Add max loss percent input.
  - [x] Display calculated stop loss price.
  - [x] Display calculated target price.
  - [x] Display risk/reward ratio.
  - [x] Show inline validation errors.
  - [ ] Verify manually: input changes update derived values correctly.
  - [x] Verify: calculation tests and `pnpm --filter web type-check`.

### Checkpoint: Usable non-AI analysis page

- [x] User can select a symbol.
- [x] User can view chart and latest news.
- [x] User can calculate stop loss and target.
- [x] No AI key is required for this checkpoint.

## Phase 3: Backend AI analysis

- [x] Task 6: Add per-user AI credential storage, settings API, and settings UI
  - [x] Add Prisma model for per-user AI provider credentials.
  - [x] Store OpenAI API keys encrypted at rest.
  - [x] Add `GET /api/v1/ai/credentials` for connection status.
  - [x] Add `POST /api/v1/ai/credentials/openai` to save/update OpenAI API key and optional model.
  - [x] Add `POST /api/v1/ai/credentials/openai/test` to validate a user credential.
  - [x] Add `DELETE /api/v1/ai/credentials/openai` to disconnect.
  - [x] Add `/settings/ai` UI for connect, test, update model, and disconnect.
  - [x] Ensure raw saved keys are never returned or displayed.
  - [x] Add tests for save, status, test, delete, unauthenticated access, and current-user isolation.
  - [x] Verify: credential route/service tests.
  - [x] Verify: `pnpm --filter web type-check`

- [x] Task 7: Implement AI analysis service wrapper
  - [x] Add server-only AI service.
  - [x] Accept the current user’s decrypted OpenAI API credential from the credential service.
  - [x] Use optional per-user model setting or default model.
  - [x] Build compact prompt from quote, bars, news, and planner.
  - [x] Request strict structured JSON output.
  - [x] Validate model response with Zod.
  - [x] Handle missing credential, disabled credential, provider failures, parse failures, and timeout.
  - [x] Add mocked service tests.
  - [x] Verify: `pnpm --filter web test -- apps/web/lib/services/__tests__/ai-analysis.test.ts`
  - [x] Verify: `pnpm --filter web type-check`

- [x] Task 8: Add `POST /api/v1/analysis/analyze` route with credential lookup and guardrails
  - [x] Authenticate request with `authenticateRequest`.
  - [x] Validate request body.
  - [x] Load current user’s enabled AI provider credential.
  - [x] Return `403` with a clear credential-required error if the user has not connected AI.
  - [x] Fetch quote, bars, and news server-side.
  - [x] Apply per-user or per-request-identity rate limit.
  - [x] Cap bars/news included in AI context.
  - [x] Add educational disclaimer to prompt and response.
  - [x] Avoid logging secrets or full sensitive prompts.
  - [x] Call AI analysis service.
  - [x] Return structured `analysis` and `dataContext`.
  - [x] Add route tests for `401`, `400`, `403`, `429`, `503`, `502`, and success.
  - [x] Verify: `pnpm --filter web test -- apps/web/app/api/v1/analysis/analyze/route.test.ts`
  - [x] Verify: `pnpm --filter web type-check`

### Checkpoint: Backend AI ready

- [ ] Credential settings flow works and stores encrypted user-owned OpenAI API keys.
- [x] API route tests pass.
- [x] AI service tests pass.
- [x] Missing user AI credential behavior is graceful and links to `/settings/ai`.
- [ ] Manual API call works locally after saving a user-owned OpenAI API key.

## Phase 4: Frontend AI integration

- [x] Task 9: Connect `Analyze` button to backend
  - [x] Disable button until symbol and planner values are valid.
  - [x] Submit symbol/range/interval/planner to `/api/v1/analysis/analyze`.
  - [x] Show loading state while request is active.
  - [x] Prevent duplicate submissions.
  - [x] Store returned analysis in component state.
  - [x] Show friendly errors for invalid input, missing AI credential, rate limit, config, and provider failures.
  - [ ] Verify manually: without an AI credential, analyze shows a link to `/settings/ai`.
  - [ ] Verify manually: after connecting an OpenAI API key, complete symbol -> planner -> analyze flow.
  - [x] Verify: `pnpm --filter web type-check`

- [x] Task 10: Render structured AI analysis result
  - [x] Add `AnalysisResultCard`.
  - [x] Render recommendation and confidence.
  - [x] Render summary, technical setup, news summary, key levels, entry considerations, risk management, warnings, and disclaimer.
  - [x] Format prices consistently.
  - [x] Ensure responsive layout.
  - [ ] Verify manually with sample bullish/bearish/neutral responses.
  - [x] Verify: `pnpm --filter web type-check`

### Checkpoint: End-to-end MVP

- [ ] Full `/analysis` flow works.
- [x] OpenAI key is encrypted at rest and never exposed client-side.
- [ ] UI works on desktop and mobile.
- [x] Changed tests pass.
- [x] TypeScript passes.

## Phase 5: Quality, docs, and polish

- [x] Task 11: Add documentation and environment guidance
  - [x] Document user-owned OpenAI API key setup.
  - [x] Document that ChatGPT Plus/Pro subscription OAuth is not used for embedded app analysis.
  - [x] Add `/settings/ai` ChatGPT Subscription section explaining why it is unavailable for embedded app API calls.
  - [x] Document optional `OPENAI_MODEL`.
  - [x] Add per-user custom OpenAI-compatible API endpoint support.
  - [x] Document optional `OPENAI_API_BASE_URL`.
  - [x] Document optional `AI_ANALYSIS_ENABLED` if implemented.
  - [x] Explain educational/not-financial-advice limitation.
  - [x] Include local smoke test steps.

- [ ] Task 12: Run final validation and fix caused regressions
  - [x] Run: `pnpm --filter web test`
  - [x] Run: `pnpm --filter web type-check`
  - [ ] Optional run: `pnpm --filter web build`
  - [ ] Manual smoke test: `/settings/ai` connect/test, then `/analysis?symbol=AAPL`, planner, analyze response.
  - [x] Fix only regressions caused by this feature.

## Optional post-MVP

- [ ] Persist analysis history per user.
- [ ] Draw entry/stop/target price lines on the chart.
- [ ] Add position sizing based on max dollar risk.
- [ ] Compute technical indicators server-side for better AI context.
- [ ] Add streaming AI response after structured non-streaming flow is stable.
- [ ] Add Custom GPT / ChatGPT Action integration where ChatGPT calls this app via OAuth, for users who specifically want a ChatGPT-native experience.
