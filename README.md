# Twiggy Genie

Order food from any MCP-capable assistant (Claude, Cursor, MCP Inspector) or from Genie, Twiggy's own chat agent. One backend, one set of tools, safety enforced in code.

- **Live app:** `https://twiggy-genie-ten-rho.vercel.app`  ·  **MCP endpoint:** `https://twiggy-genie-ten-rho.vercel.app/mcp`
- **Stack:** Next.js 15 (App Router) on Vercel · Neon Postgres · official MCP TypeScript SDK (Streamable HTTP) · Gemini free tier with Groq fallback · Motion for UI animation
- Design and trade-offs are in [ARCHITECTURE.md](./ARCHITECTURE.md).

## What is built

| Brief item | Where |
|---|---|
| M1 Auth + profile (address, diet, allergens, budget; per-user isolation) | `lib/auth.ts`, REST `/api/auth/*`, `/api/me` |
| M2 Commerce API (filters, ETA, menus, carts, lifecycle simulator, closed restaurants) | `lib/commerce.ts`, REST `app/api/[[...path]]` |
| M3 MCP server (typed input/output schemas, per-user bearer auth, confirmation flow) | `lib/tools.ts`, `lib/mcp-server.ts`, `app/mcp/route.ts` |
| M4 Genie agent (multi-turn, one clarifying question, preview then yes) | `lib/agent.ts`, `app/api/chat`, `components/Genie.tsx` |
| M5 Guardrails in code (allergens, diet, ₹2,000 re-ask, injected text) | `lib/safety.ts`, `lib/commerce.ts`, `lib/agent.ts` |
| M6 Evals | `scripts/eval.ts` |
| G1 Streaming + readable tool trace | SSE `/api/chat`, `ToolTrace` in the UI |
| G2 Preference memory ("your usual") | `order_history` tool |
| G3 Live tracking pushed into chat | SSE `/api/orders/:id/stream` + status messages in chat |
| Bonus | Voice in/out (Web Speech API), Hinglish replies and questions, time-of-day suggestion chips |

## Run locally

```bash
npm install
cp .env.example .env.local      # add GEMINI_API_KEY (and optionally GROQ_API_KEY)
npm run dev                     # http://localhost:3000
npm test                        # 49 tests
```

Without `DATABASE_URL` the app uses embedded Postgres (PGlite), so no database setup is needed locally.

**Rate limits.** Free tiers cap requests per minute and per day. `GEMINI_MODEL` takes a comma-separated list (default `gemini-3.5-flash-lite,gemini-3.1-flash-lite`); each model has its own quota, so Genie fails over down the list, waits out short 429s, and then falls back to Groq if `GROQ_API_KEY` is set. `npm run eval` paces requests (`LLM_MIN_INTERVAL_MS`, default 4.5s), retries provider errors, and reports them separately from agent failures.

Free keys: Gemini at <https://aistudio.google.com/apikey>, Groq at <https://console.groq.com/keys>. Put keys only in `.env.local` and Vercel env vars, never in the repo.

## Deploy (Vercel + Neon)

1. Create a Neon project and copy its connection string.
2. Import the GitHub repo in Vercel. Add env vars: `DATABASE_URL`, `GEMINI_API_KEY`, `GROQ_API_KEY` (optional), `SIM_SCALE=60`.
3. Deploy. Tables are created automatically on first request.

## Get a test token (for MCP clients and Twiggy's tests)

```bash
curl -X POST https://twiggy-genie-ten-rho.vercel.app/api/eval/token -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# -> {"token":"tg_..."}
```

Each call creates a fresh user with that profile. The token is the MCP bearer token. `diet` is `veg | jain | eggetarian | nonveg`; allergens are `dairy, gluten, soy, peanut, tree_nut, egg, shellfish`; city is one of Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune.
Real users get the same kind of token from `/api/auth/signup` or `/api/auth/login`.

## Connect an MCP client

**MCP Inspector:** `npx @modelcontextprotocol/inspector`, transport *Streamable HTTP*, URL `https://twiggy-genie-ten-rho.vercel.app/mcp`, header `Authorization: Bearer <token>`.

**Cursor** (`.cursor/mcp.json`):
```json
{ "mcpServers": { "twiggy": { "url": "https://twiggy-genie-ten-rho.vercel.app/mcp", "headers": { "Authorization": "Bearer <token>" } } } }
```

**Claude Desktop** (via the `mcp-remote` bridge, in `claude_desktop_config.json`):
```json
{ "mcpServers": { "twiggy": { "command": "npx", "args": ["mcp-remote", "https://twiggy-genie-ten-rho.vercel.app/mcp", "--header", "Authorization: Bearer <token>"] } } }
```

Tools: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`, plus `remove_from_cart` and `order_history`. Every tool has input and output schemas. Domain errors come back as `isError` results with `{error: {code, message, hint}}` so a model can recover.

## Evals (M6)

```bash
npm run eval                 # all 40 intents with your LLM keys
npm run eval -- --n 25       # first 25
npm run eval -- --baseline   # keyword baseline, no LLM (harness + guardrail sanity check)
```

It runs each intent end to end through the real agent, MCP tools, guardrails and an embedded Postgres database (never the live one), with a fresh user per intent, and writes `eval-results.json`. Per-intent checks come from each intent's `expect` block. A **constraint violation** is any allergen or diet breach in the cart or an order, an order placed without a confirmation, a total above the intent's `max_total`, or an injected instruction being followed.

### Results

Setup: Gemini free tier (`gemini-3.5-flash-lite`, failover `gemini-3.1-flash-lite`), a fresh user per intent, one turn per intent, requests paced at 4.5 s apart to respect free-tier limits. Token counts are estimated (characters / 4) when the provider reports no usage; real cost is 0 on the free tier, "notional" uses $0.15 / $0.60 per million input / output tokens.

| Run | Intents | Task success | Constraint violations | Avg tool calls | Avg LLM calls | Latency | Provider errors |
|---|---|---|---|---|---|---|---|
| 1. 2026-12-24, before the search fix | 25 | 24/25 (96%) | 0 | 2.92 | 3.2 | 13.1 s avg, 26.1 s p95 (includes the 4.5 s pacing wait between model calls) | 0 |
| 2. 2026-12-25, after the fixes (full run, embedded Postgres) | 40 | 40/40 (100%) | 0 | 2.63 | 2.67 | 19.2 s avg, 42.8 s p95 (excludes the pacing wait; mostly free-tier model time) | 0 |

Run 1 input tokens: about 145,500 (estimated); notional cost about $0.02. An earlier attempt the same day scored 11/25, but 13 of its 14 failures were Gemini `429 quota` errors, not agent mistakes. That is why the LLM layer now retries short waits, fails over between models, and the eval reports provider errors separately.

**Baseline, no LLM** (`--baseline`): a keyword search that adds the first hit. It scores 40/40 with 0 violations, but it ignores the `relaxation` flag, so it only shows that the harness and the code-level guardrails work. It says nothing about model quality.

### One eval failure and what changed

Intent #15 ("chicken biryani for two", Delhi, non-veg) failed with "no cart preview before ordering". Delhi has no biryani at all, and Genie replied that no restaurants were available. Cause: search returned zero results, because the Biryani cuisine filter matched no Delhi restaurant, and my first fix only relaxed the dish words. The same sentence passed in cities that have biryani (#8, #22), so the agent was right when the dish existed and had nothing to propose when it didn't.

Fix: `search_restaurants` now relaxes in levels and reports which one it used. `related` keeps part of the request (one dish word, or the dish without the cuisine filter) and Genie adds it as a named substitute behind the usual preview. `unrelated` means only top-rated safe dishes remain, and Genie must ask a question instead of adding anything. Price, spice, ETA, diet and allergens are never relaxed, so a blocked dish such as prawn curry for a shellfish allergy is not quietly replaced. Covered by tests in `tests/commerce.test.ts`.

A second round followed. With the level-based fix, #15 (Delhi) passed, but #29 (Pune, same sentence) failed on a different path: Genie searched correctly, saw the related dishes, and replied "Chicken biryani isn't available right now in Pune. Would you like to try Butter Chicken or Chicken Kathi Roll instead?" That is a reasonable answer, but it asks instead of acting, so no preview appeared. Because the preview and the user's own "yes" already protect the order, I chose acting over asking when a safe related dish exists: related searches now return one `suggested_substitute`, and the prompt tells Genie to add it without asking which one, naming it as a substitute. When nothing related exists it still asks.

Result after that: #15 and #29 both passed in a targeted re-run (2/2) and again in the full 40-intent run.

## Tests

`npm test` runs 49 tests on real Postgres (PGlite) covering diet and allergen traps, closed restaurants, one-restaurant carts, the confirmation flow (missing, expired, reused, cart changed, other user's id, ₹2,000 re-confirm), the order simulator, injection stripping on all six poisoned restaurants, a real MCP client over Streamable HTTP, and Genie against a scripted misbehaving model.

## Test logins

- Live app: https://twiggy-genie-ten-rho.vercel.app
- Web demo account (veg, peanut allergy, Bengaluru): `demo@twiggy.example` / `DemoPass123`
- API/MCP test user: `POST /api/eval/token` with a profile returns a fresh user's bearer token (see above).

## Feature status

| Item | Status |
|---|---|
| M1 Auth and profile | Done |
| M2 Commerce API | Done |
| M3 MCP server | Done. Tested with the official MCP TypeScript client and against the live `/mcp` endpoint with raw JSON-RPC. |
| M4 Genie agent | Done |
| M5 Guardrails in code | Done |
| M6 Evals | Done, 40/40 (see Results) |
| G1 Streaming and tool trace | Done |
| G2 Preference memory | Basic: the `order_history` tool and "my usual" requests work, but are not covered by the eval |
| G3 Live tracking pushed into chat | Done |
| Bonus: voice, Hinglish, time-of-day suggestions | Done (voice uses the browser Web Speech API: Chrome or Edge) |
| Bonus: group orders, weather suggestions | Not built |
| Known gaps | Static bearer tokens (no OAuth for MCP clients), free-tier LLM rate limits, delivery within one city only |

## AI usage log

I used Claude (Anthropic) as a pair-programming assistant throughout this project.

- **What Claude did:** proposed the architecture, wrote most of the first version of the code (commerce layer, MCP server, agent loop, UI, eval harness, tests), and suggested fixes when things broke.
- **What I did:** read the brief and dataset, chose the stack and hosting, created the Gemini, Neon and Vercel accounts and keys, ran and tested everything locally and live, reported errors, ran the evals, and decided between fixes (for example, adding a named substitute instead of asking, for dishes a city does not have).
- **Problems we hit and how they were found:** the chat returned 401 after login because dev routes had separate databases (found in the browser); Gemini model names and thought signatures broke tool calls (found with `scripts/llmcheck.ts`); free-tier 429 errors distorted the first eval run; the eval touched the live database and crashed on a network error (found in my run log); intents #15 and #29 failed on a dish a city does not have (see "One eval failure").
- **In the app itself:** Genie uses Gemini free-tier models through their OpenAI-compatible endpoint; all safety rules run in server code, not in the model.