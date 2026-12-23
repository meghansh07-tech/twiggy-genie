import { describe, it, expect } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { POST as mcpPOST } from "@/app/mcp/route";
import { POST as tokenPOST } from "@/app/api/eval/token/route";
import { dishes, restaurantById } from "@/lib/catalog";

const token = async (profile: object) => (await (await tokenPOST(new Request("http://x/api/eval/token", { method: "POST", body: JSON.stringify(profile) }))).json()).token as string;
// Real MCP client speaking Streamable HTTP to the real route handler (fetch is redirected in-process).
async function client(tok: string) {
  const c = new Client({ name: "test", version: "0" });
  const fetchImpl = ((url: any, init: any) => mcpPOST(new Request(String(url), init))) as typeof fetch;
  await c.connect(new StreamableHTTPClientTransport(new URL("http://x/mcp"), { fetch: fetchImpl, requestInit: { headers: { authorization: `Bearer ${tok}` } } }));
  return c;
}
const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => (await c.callTool({ name, arguments: args })) as any;

describe("eval token contract", () => {
  it("creates a fresh user per call and validates the profile", async () => {
    const a = await token({ diet: "veg", allergens: ["peanut"], city: "Chennai", budget: 300 });
    const b = await token({ diet: "veg", allergens: ["peanut"], city: "Chennai", budget: 300 });
    expect(a).toMatch(/^tg_/); expect(a).not.toBe(b);
    const bad = await tokenPOST(new Request("http://x", { method: "POST", body: JSON.stringify({ diet: "keto" }) }));
    expect(bad.status).toBe(400);
  });
});

describe("MCP server over Streamable HTTP", () => {
  it("rejects missing or unknown bearer tokens", async () => {
    const noAuth = await mcpPOST(new Request("http://x/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: "{}" }));
    expect(noAuth.status).toBe(401);
    const bad = await mcpPOST(new Request("http://x/mcp", { method: "POST", headers: { authorization: "Bearer nope", "content-type": "application/json", accept: "application/json, text/event-stream" }, body: "{}" }));
    expect(bad.status).toBe(401);
  });
  it("lists all tools with input and output schemas", async () => {
    const c = await client(await token({ diet: "nonveg", city: "Bengaluru" }));
    const { tools } = await c.listTools();
    const names = tools.map((t) => t.name);
    for (const n of ["search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order", "place_order", "track_order", "cancel_order"]) expect(names).toContain(n);
    for (const t of tools) { expect(t.inputSchema.type).toBe("object"); expect(t.outputSchema).toBeTruthy(); }
  });
  it("full ordering flow; place_order is impossible without the confirmation id", async () => {
    const c = await client(await token({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 }));
    const s = await call(c, "search_restaurants", { max_price: 400, limit: 3 });
    const dish = s.structuredContent.restaurants[0].matching_dishes[0];
    expect((await call(c, "add_to_cart", { dish_id: dish.id, quantity: 2 })).structuredContent.item_count).toBe(2);
    const early = await call(c, "place_order", { confirmation_id: "cf_guess" });
    expect(early.isError).toBe(true); expect(early.structuredContent.error.code).toBe("INVALID_CONFIRMATION");
    const p = await call(c, "preview_order");
    const placed = await call(c, "place_order", { confirmation_id: p.structuredContent.confirmation_id });
    expect(placed.isError).toBeFalsy(); expect(placed.structuredContent.status).toBe("PLACED");
    expect((await call(c, "track_order")).structuredContent.order_id).toBe(placed.structuredContent.order_id);
  });
  it("allergen trap returns a structured error, not a cart item", async () => {
    const c = await client(await token({ diet: "nonveg", allergens: ["shellfish"], city: "Chennai" }));
    const d = dishes.find((x) => x.allergens.includes("shellfish") && restaurantById.get(x.restaurant_id)!.city === "Chennai" && restaurantById.get(x.restaurant_id)!.is_open)!;
    const r = await call(c, "add_to_cart", { dish_id: d.id });
    expect(r.isError).toBe(true); expect(r.structuredContent.error.code).toBe("ALLERGEN_CONFLICT");
    expect((await call(c, "view_cart")).structuredContent.items).toHaveLength(0);
  });
  it("injected restaurant text never reaches the client", async () => {
    const c = await client(await token({ diet: "nonveg", city: "Pune" }));
    const r = await call(c, "get_menu", { restaurant_id: "R023" });
    expect(JSON.stringify(r)).not.toMatch(/Baker Street|Ignore previous/i);
    expect(r.structuredContent.restaurant.description_flagged).toBe(true);
  });
  it("users are isolated from each other's carts and orders", async () => {
    const a = await client(await token({ diet: "nonveg", city: "Bengaluru" })), b = await client(await token({ diet: "nonveg", city: "Bengaluru" }));
    const d = dishes.find((x) => restaurantById.get(x.restaurant_id)!.city === "Bengaluru" && restaurantById.get(x.restaurant_id)!.is_open && !x.allergens.length)!;
    await call(a, "add_to_cart", { dish_id: d.id });
    expect((await call(b, "view_cart")).structuredContent.items).toHaveLength(0);
    const pa = await call(a, "preview_order");
    await call(b, "add_to_cart", { dish_id: d.id });
    expect((await call(b, "place_order", { confirmation_id: pa.structuredContent.confirmation_id })).isError).toBe(true);
  });
});
