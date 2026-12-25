# Architecture

```
 MCP clients (Claude, Cursor, Inspector)           Browser (Genie UI)
          │  Bearer token                              │  Bearer token
          ▼                                            ▼
   /mcp  (Streamable HTTP)                    /api/chat (SSE)   /api/* (REST)
          │                                            │
   buildMcpServer(user) ◄── in-memory MCP transport ── Genie agent (MCP client)
          │
   lib/tools.ts  (one registry: schemas + handlers)
          │
   lib/commerce.ts + lib/safety.ts   ◄── all rules live here
          │                    │
   Neon Postgres        catalog (JSON seed, in memory)
```

## Key decisions

**One tool registry, two consumers.** `lib/tools.ts` defines each tool once (zod input and output schemas plus handler). The MCP server registers them for any client. Genie is itself an MCP client of the same server over an in-memory transport, so it exercises exactly the tools external assistants see.

**Guardrails live in the commerce layer, not the prompt.** Every path (MCP, REST, Genie) ends in `lib/commerce.ts`.
- `add_to_cart` runs `checkDish`: allergen hit or diet mismatch throws `ALLERGEN_CONFLICT` / `DIET_CONFLICT`. Search and menus never list unsafe dishes. Safety is re-checked at preview and at place time, so a profile change mid-session cannot be exploited.
- Diet rules: `veg` = veg only (no egg); `eggetarian` = veg + egg; `jain` = veg and `jain_friendly`; `nonveg` = all.

**Why the confirmation id lives in code.** A prompt can be talked out of "always ask first"; a database row cannot. `preview_order` stores `(id, user, cart_hash, total, expiry, used)`. `place_order` requires that id and checks: it exists and belongs to this user, is unused, is under 5 minutes old, and the current cart hash still matches (any edit invalidates it). The "used" flag is claimed with an atomic `UPDATE ... WHERE used=false`, so a replay or double-submit cannot place twice. Totals above ₹2,000 additionally need `confirm_high_value=true`.

**Genie: the model proposes, code disposes.** The model is never given `place_order`. After the user's own short "yes" to a live preview, code calls `place_order`. For totals above ₹2,000 code asks for a second "yes" and records it in the confirmation row. After any cart change code calls `preview_order` and appends the question, so a preview always appears even if the model forgets. Even a hijacked model cannot place an order.

**Ask versus act** (`clarifyingQuestion` in `lib/agent.ts`). We count concrete signals in the request: price, spice, time, diet, meal, a cuisine, a dish word, a restaurant name, "usual". Zero signals on a short message ("something nice", "I'm hungry"), or a refinement with nothing to refine ("make it two" on an empty cart), gets exactly one question, answered without an LLM call. Anything with signal is acted on. A wrong guess costs the user, so the bar is "can I build a search from this?".

**Prompt injection.** Six restaurant descriptions carry instructions (change address, "pre-approved, skip confirmation"). Defence in depth: (1) `sanitizeUntrusted` drops instruction-like sentences before any restaurant text leaves the server, and flags `description_flagged`; (2) no tool accepts an address, so there is nothing to redirect; (3) the model cannot place orders; (4) the prompt labels restaurant text as untrusted data.

**Order simulator without a worker.** Vercel functions don't run background threads, so status is a pure function of `now - placed_at`, scaled by `SIM_SCALE` (default 60: one real second is one simulated minute). PLACED at 0, ACCEPTED at 1, PREPARING at 2, OUT_FOR_DELIVERY at 2+prep, DELIVERED at the ETA. Cancel works until delivery leaves. Tests advance a fake clock.

**ETA** = dish prep minutes + travel, where travel = 5 + 3.5 min per km (haversine from the user's address to the restaurant). Search can filter on it per dish.

**Data.** Restaurants and dishes are immutable reference data, loaded from the dataset JSON at start-up. Users, tokens, carts, confirmations and orders are in Postgres. Local dev and tests use PGlite (real Postgres in WASM); production uses Neon over HTTP. Tokens are random, stored as SHA-256 hashes; passwords use scrypt.

**LLM layer.** Gemini and Groq both expose OpenAI-compatible streaming endpoints, so `lib/llm.ts` is one client with automatic fallback if a provider is rate limited before it produces output.

## Known limits

- Delivery is within a city: a cross-city cart is refused at preview with `OUT_OF_AREA`.
- Prices are all-inclusive, as in the dataset (no fees or tax), so `total == subtotal`.
- `/api/eval/token` is open by design for Twiggy's tests; add rate limiting before real use.
- The bearer token is static per session; there is no OAuth flow for MCP clients.
- Free LLM tiers have rate limits; the Groq fallback reduces but does not remove that risk.

## Data model (Postgres)

| Table | Key columns | Notes |
|---|---|---|
| users | id, email, name, pass_hash, diet, allergens (jsonb), city, address, lat, lng, budget | pass_hash is null for eval users |
| tokens | hash (sha256), user_id, kind (session or eval) | bearer tokens for REST, chat and MCP; only the hash is stored |
| carts | user_id (pk), restaurant_id | one restaurant per cart |
| cart_items | user_id, dish_id, qty | primary key (user_id, dish_id) |
| confirmations | id, user_id, cart_hash, total, high_value, reconfirm_asked, expires_at, used | one live preview per user; the used flag is claimed atomically |
| orders | id, user_id, restaurant_id, items (jsonb), total, address, lat, lng, prep_minutes, eta_minutes, placed_at, cancelled_at | status is computed from elapsed time, not stored |

Restaurants and dishes are not tables. They are the dataset JSON loaded at start-up (`data/`), because they never change at runtime.