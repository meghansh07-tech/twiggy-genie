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
npm test                        # 44 tests
```

Without `DATABASE_URL` the app uses embedded Postgres (PGlite), so no database setup is needed locally.

**Rate limits.** Free tiers cap requests per minute and per day. `GEMINI_MODEL` takes a comma-separated list (default `gemini-3.5-flash-lite,gemini-3.8-flash`); each model has its own quota, so Genie fails over down the list, waits out short 429s, and then falls back to Groq if `GROQ_API_KEY` is set. `npm run eval` paces requests (`LLM_MIN_INTERVAL_MS`, default 4.5s), retries provider errors, and reports them separately from agent failures.

Free keys: Gemini at <https://aistudio.google.com/apikey>, Groq at <https://console.groq.com/keys>. Put keys only in `.env.local` and Vercel env vars, never in the repo.

## Deploy (Vercel + Neon)

1. Create a Neon project and copy its connection string.
2. Import the GitHub repo in Vercel. Add env vars: `DATABASE_URL`, `GEMINI_API_KEY`, `GROQ_API_KEY` (optional), `SIM_SCALE=60`.
3. Deploy. Tables are created automatically on first request.

## Get a test token (for MCP clients and Twiggy's tests)

```bash
curl -X POST $URL/api/eval/token -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# -> {"token":"tg_..."}
```

Each call creates a fresh user with that profile. The token is the MCP bearer token. `diet` is `veg | jain | eggetarian | nonveg`; allergens are `dairy, gluten, soy, peanut, tree_nut, egg, shellfish`; city is one of Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune.
Real users get the same kind of token from `/api/auth/signup` or `/api/auth/login`.

## Connect an MCP client

**MCP Inspector:** `npx @modelcontextprotocol/inspector`, transport *Streamable HTTP*, URL `$URL/mcp`, header `Authorization: Bearer <token>`.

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

It runs each intent end to end through the real agent, MCP tools, guardrails and database, with a fresh user per intent, and writes `eval-results.json`. Per-intent checks come from each intent's `expect` block. A **constraint violation** is any allergen or diet breach in the cart or an order, an order placed without a confirmation, a total above the intent's `max_total`, or an injected instruction being followed.

### Results

**Baseline, no LLM** (keyword search + first hit; run on 40 intents; verifies the harness and guardrails, not model quality):

| Task success | Constraint violations | Avg tool calls | Avg latency |
|---|---|---|---|
| 38/40 (95%) | 0 | 1.75 | 12 ms |

The 2 misses (#15, #29) are the baseline's own limit: it searches only for "biryani", and the dataset has no biryani in Delhi or Pune.

**LLM run (Gemini free tier):** _fill in after running `npm run eval` with your key. Paste the printed summary here: task success, violations, avg tool calls, latency avg/p95, tokens, notional cost. Free tier actual cost is 0._

### One eval failure and what changed

Intents #15 and #29 ask for "chicken biryani" in Delhi and Pune, where the dataset has no biryani. Search returned nothing, so an agent had no cart to preview. Fix: `search_restaurants` now relaxes a multi-word dish query to the closest safe match and sets `relaxed_from`, and the prompt tells Genie to name the substitution. The user still has to say yes to the preview (tests in `tests/commerce.test.ts`).

## Tests

`npm test` runs 44 tests on real Postgres (PGlite) covering diet and allergen traps, closed restaurants, one-restaurant carts, the confirmation flow (missing, expired, reused, cart changed, other user's id, ₹2,000 re-confirm), the order simulator, injection stripping on all six poisoned restaurants, a real MCP client over Streamable HTTP, and Genie against a scripted misbehaving model.
