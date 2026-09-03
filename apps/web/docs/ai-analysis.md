# AI-Powered Stock Analysis

The `/analysis` dashboard page lets an authenticated user select a symbol, review live market context, build an entry plan, and request structured AI commentary.

## Credential model

AI analysis uses **user-owned OpenAI or OpenAI-compatible API credentials**:

1. Open `/settings/ai`.
2. Paste an API key for OpenAI or a compatible hosted provider.
3. Optionally set a model name, such as `gpt-4o-mini`.
4. Optionally set an API endpoint base URL, such as `https://api.openai.com/v1` or another OpenAI-compatible `/v1` endpoint.
5. Save the credential.
6. Use **Test connection** to verify the saved key, endpoint, and selected model.

Saved API keys are encrypted at rest using the app `ENCRYPTION_KEY` and are never returned by API responses or displayed after saving. The API endpoint URL is not secret and is shown in `/settings/ai`. To rotate a key, paste a new key and save again. To remove it, use **Disconnect**.

## ChatGPT subscription note

`/settings/ai` shows a **ChatGPT Subscription** section, but it is intentionally unavailable for this embedded app flow.

This integration does **not** use ChatGPT Plus/Pro subscription OAuth and does not spend a user's ChatGPT subscription quota. Embedded app calls to OpenAI use the OpenAI API with API keys and separate API billing.

If a ChatGPT-native workflow is needed later, the supported direction is a Custom GPT / ChatGPT Action where ChatGPT authenticates into this app and calls its APIs. That is different from this app using a user's ChatGPT subscription for server-side OpenAI API calls.

## Environment variables

Required because OpenAI keys are encrypted before storage:

- `ENCRYPTION_KEY` — 64-character hex string, used by `apps/web/lib/crypto.ts`.

Optional AI settings:

- `OPENAI_MODEL` — default model when a user has not saved a model. The app default is `gpt-4o-mini`.
- `OPENAI_API_BASE_URL` — optional default OpenAI-compatible base URL when a user has not saved one. The app default is `https://api.openai.com/v1`.
- `AI_ANALYSIS_ENABLED` — set to `false` to disable AI analysis globally. Any other value, or unset, leaves analysis enabled.

Do not set a shared `OPENAI_API_KEY` for this feature unless you intentionally want centrally funded usage. The MVP flow expects each user to save their own API key in `/settings/ai`.

Custom API endpoints are treated as server-side fetch targets. To reduce SSRF risk, the app requires HTTPS endpoints, rejects localhost/private IP literal endpoints, and rejects URLs containing credentials, query strings, or fragments. Prefer hosted OpenAI-compatible providers or a public controlled proxy rather than a local network URL.

## Local smoke test

1. Start the app dependencies and web app:
   ```powershell
   docker compose up -d postgres
   pnpm --filter web db:push
   pnpm --filter web dev
   ```
2. Sign in at `http://localhost:3000`.
3. Open `/settings/ai` and save a user-owned API key. Keep the endpoint as `https://api.openai.com/v1` or enter another OpenAI-compatible hosted endpoint.
4. Click **Test connection** and confirm the connected state updates.
5. Open `/analysis?symbol=AAPL`.
6. Confirm quote, chart, news, and planner values render.
7. Click **Analyze**.
8. Confirm a structured result appears with recommendation, confidence, summary, technical setup, news summary, key levels, entry considerations, risk management, warnings, and disclaimer.

## Safety and output handling

AI responses are treated as untrusted data. The server asks OpenAI for strict JSON, parses the response, validates it with Zod, and returns only the structured fields the UI renders. The prompt includes an educational-use disclaimer and instructs the model not to provide guarantees or personalized financial advice.

AI output can be wrong or stale. Treat it as educational commentary only, not financial advice.
