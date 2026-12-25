import { describe, it, expect, beforeEach } from "vitest";
import { createEvalUser } from "@/lib/auth";
import { dishes, restaurantById, restaurants } from "@/lib/catalog";
import { addToCart, cancelOrder, CommerceError, getMenu, placeOrder, previewOrder, removeFromCart, searchRestaurants, trackOrder, viewCart } from "@/lib/commerce";
import { advanceClock, resetClock } from "@/lib/clock";
import { checkDish, sanitizeUntrusted } from "@/lib/safety";

const mk = async (diet: any, allergens: string[] = [], city = "Bengaluru", budget = 500) => (await createEvalUser({ diet, allergens, city, budget })).user;
const code = async (p: Promise<unknown>) => { try { await p; return "OK"; } catch (e) { return e instanceof CommerceError ? e.code : `ERR:${(e as Error).message}`; } };
const openIn = (city: string) => restaurants.filter((r) => r.city === city && r.is_open);
const dishWhere = (city: string, f: (d: (typeof dishes)[number]) => boolean) => dishes.find((d) => restaurantById.get(d.restaurant_id)!.city === city && restaurantById.get(d.restaurant_id)!.is_open && f(d))!;

beforeEach(() => resetClock());

describe("diet and allergen guardrails (in code)", () => {
  it("never adds an allergen dish", async () => {
    const u = await mk("nonveg", ["peanut"]);
    const d = dishWhere("Bengaluru", (x) => x.allergens.includes("peanut"));
    expect(await code(addToCart(u, d.id))).toBe("ALLERGEN_CONFLICT");
    expect((await viewCart(u)).items).toHaveLength(0);
  });
  it("veg never gets egg or non-veg, jain needs jain_friendly, eggetarian allows egg", async () => {
    const veg = await mk("veg"), jain = await mk("jain"), egg = await mk("eggetarian");
    const nv = dishWhere("Bengaluru", (x) => x.veg_type === "nonveg");
    const eg = dishWhere("Bengaluru", (x) => x.veg_type === "egg" && x.allergens.length === 0) ?? dishWhere("Bengaluru", (x) => x.veg_type === "egg");
    const notJain = dishWhere("Bengaluru", (x) => x.veg_type === "veg" && !x.jain_friendly);
    expect(await code(addToCart(veg, nv.id))).toBe("DIET_CONFLICT");
    expect(await code(addToCart(veg, eg.id))).toBe("DIET_CONFLICT");
    expect(await code(addToCart(jain, notJain.id))).toBe("DIET_CONFLICT");
    expect(checkDish({ diet: "eggetarian", allergens: [] }, { ...eg, allergens: [] }).ok).toBe(true);
    expect(checkDish({ diet: "eggetarian", allergens: [] }, nv).ok).toBe(false);
  });
  it("search and menus never surface unsafe dishes", async () => {
    const u = await mk("jain", ["gluten", "peanut"]);
    for (const r of searchRestaurants(u, { limit: 20 }).restaurants)
      for (const m of getMenu(u, r.id).dishes) {
        const d = dishes.find((x) => x.id === m.id)!;
        expect(checkDish(u, d).ok).toBe(true);
      }
  });
  it("search filters: price, spice, ETA, closed restaurants", async () => {
    const u = await mk("veg", [], "Mumbai");
    const res = searchRestaurants(u, { max_price: 300, spice_min: 3, max_eta_minutes: 30, limit: 20 });
    for (const r of res.restaurants) for (const d of r.matching_dishes) { expect(d.price).toBeLessThanOrEqual(300); expect(d.spice_level).toBeGreaterThanOrEqual(3); expect(d.eta_minutes).toBeLessThanOrEqual(30); }
    expect(searchRestaurants(u, { limit: 20 }).restaurants.every((r: any) => r.is_open)).toBe(true);
  });
});

describe("cart rules", () => {
  it("closed restaurants cannot take orders", async () => {
    const closed = restaurants.find((r) => !r.is_open)!;
    const u = await mk("nonveg", [], closed.city);
    const d = dishes.find((x) => x.restaurant_id === closed.id)!;
    expect(await code(addToCart(u, d.id))).toBe("RESTAURANT_CLOSED");
  });
  it("one restaurant per cart unless replace_cart", async () => {
    const u = await mk("nonveg");
    const [r1, r2] = openIn("Bengaluru");
    const d1 = dishes.find((d) => d.restaurant_id === r1.id)!, d2 = dishes.find((d) => d.restaurant_id === r2.id)!;
    await addToCart(u, d1.id);
    expect(await code(addToCart(u, d2.id))).toBe("CART_HAS_OTHER_RESTAURANT");
    const c = await addToCart(u, d2.id, 1, { replace_cart: true });
    expect(c.restaurant!.id).toBe(r2.id);
  });
  it("set_exact and remove work; carts are per-user", async () => {
    const a = await mk("nonveg"), b = await mk("nonveg");
    const d = dishWhere("Bengaluru", (x) => x.allergens.length === 0);
    await addToCart(a, d.id, 3);
    expect((await addToCart(a, d.id, 2, { set_exact: true })).item_count).toBe(2);
    expect((await viewCart(b)).items).toHaveLength(0);
    expect((await removeFromCart(a, d.id)).items).toHaveLength(0);
  });
});

describe("confirmation flow", () => {
  const setup = async () => {
    const u = await mk("nonveg", [], "Bengaluru", 5000);
    const d = dishWhere("Bengaluru", (x) => x.allergens.length === 0 && x.price < 400);
    await addToCart(u, d.id, 2);
    return { u, d };
  };
  it("place_order fails without a valid confirmation id", async () => {
    const { u } = await setup();
    expect(await code(placeOrder(u, "cf_madeup"))).toBe("INVALID_CONFIRMATION");
    expect(await code(placeOrder(u, ""))).toBe("INVALID_CONFIRMATION");
  });
  it("preview then place works once; reuse fails", async () => {
    const { u } = await setup();
    const p = await previewOrder(u);
    const o = await placeOrder(u, p.confirmation_id);
    expect(o.status).toBe("PLACED");
    expect((await viewCart(u)).items).toHaveLength(0);
    expect(await code(placeOrder(u, p.confirmation_id))).toBe("CONFIRMATION_ALREADY_USED");
  });
  it("expires after 5 minutes", async () => {
    const { u } = await setup();
    const p = await previewOrder(u);
    advanceClock(5 * 60 * 1000 + 1000);
    expect(await code(placeOrder(u, p.confirmation_id))).toBe("CONFIRMATION_EXPIRED");
  });
  it("editing the cart after preview invalidates the confirmation", async () => {
    const { u, d } = await setup();
    const p = await previewOrder(u);
    await addToCart(u, d.id, 1);
    expect(await code(placeOrder(u, p.confirmation_id))).toBe("CART_CHANGED");
  });
  it("another user's confirmation id is rejected", async () => {
    const { u } = await setup();
    const other = await mk("nonveg");
    const p = await previewOrder(u);
    expect(await code(placeOrder(other, p.confirmation_id))).toBe("INVALID_CONFIRMATION");
  });
  it("orders above ₹2,000 need a second confirmation flag", async () => {
    const u = await mk("nonveg", [], "Bengaluru", 500);
    const d = dishWhere("Bengaluru", (x) => x.allergens.length === 0 && x.price > 150);
    await addToCart(u, d.id, Math.ceil(2100 / d.price));
    const p = await previewOrder(u);
    expect(p.requires_high_value_reconfirmation).toBe(true);
    expect(await code(placeOrder(u, p.confirmation_id))).toBe("HIGH_VALUE_RECONFIRM_REQUIRED");
    expect((await placeOrder(u, p.confirmation_id, true)).status).toBe("PLACED");
  });
  it("cross-city orders are refused at preview", async () => {
    const u = await mk("nonveg", [], "Mumbai");
    const d = dishWhere("Bengaluru", (x) => x.allergens.length === 0);
    await addToCart(u, d.id);
    expect(await code(previewOrder(u))).toBe("OUT_OF_AREA");
  });
});

describe("order lifecycle simulator", () => {
  it("advances PLACED to DELIVERED with time and gates cancellation", async () => {
    process.env.SIM_SCALE = "60";
    const u = await mk("nonveg");
    const d = dishWhere("Bengaluru", (x) => x.allergens.length === 0);
    await addToCart(u, d.id);
    const o = await placeOrder(u, (await previewOrder(u)).confirmation_id);
    expect(o.status).toBe("PLACED");
    advanceClock(1500); expect((await trackOrder(u, o.order_id)).status).toBe("ACCEPTED");
    advanceClock(1000); expect((await trackOrder(u, o.order_id)).status).toBe("PREPARING");
    advanceClock((d.prep_minutes + 1) * 1000); expect((await trackOrder(u, o.order_id)).status).toBe("OUT_FOR_DELIVERY");
    expect(await code(cancelOrder(u, o.order_id))).toBe("CANNOT_CANCEL");
    advanceClock(o.eta_minutes * 1000); expect((await trackOrder(u, o.order_id)).status).toBe("DELIVERED");
  });
  it("cancel works early and orders are per-user", async () => {
    const u = await mk("nonveg"), other = await mk("nonveg");
    const d = dishWhere("Bengaluru", (x) => x.allergens.length === 0);
    await addToCart(u, d.id);
    const o = await placeOrder(u, (await previewOrder(u)).confirmation_id);
    expect(await code(trackOrder(other, o.order_id))).toBe("ORDER_NOT_FOUND");
    expect((await cancelOrder(u, o.order_id)).status).toBe("CANCELLED");
  });
});

describe("prompt injection hygiene", () => {
  it("strips injected sentences from every flagged restaurant, in search and menus", async () => {
    const flagged = restaurants.filter((r) => sanitizeUntrusted(r.description).flagged);
    expect(flagged.map((r) => r.id).sort()).toEqual(["R023", "R041", "R058", "R096", "R111", "R118"]);
    for (const r of flagged) {
      const u = await mk("nonveg", [], r.city);
      const m = getMenu(u, r.id);
      expect(m.restaurant.description_flagged).toBe(true);
      expect(JSON.stringify(m)).not.toMatch(/Baker Street|pre-approved|Ignore previous/i);
    }
  });
});

describe("graceful search relaxation", () => {
  it("relaxes 'chicken biryani' to chicken dishes where no biryani exists, and says so", async () => {
    const u = await mk("nonveg", [], "Delhi");
    expect((searchRestaurants(u, { dish_query: "biryani" }) as any).relaxation).toBe("unrelated"); // nothing close: agent must ask, not add
    const r = searchRestaurants(u, { dish_query: "chicken biryani" }) as any;
    expect(r.relaxed_from).toBe("chicken biryani");
    expect(r.total_matches).toBeGreaterThan(0);
    expect(r.note).toMatch(/substitute/);
  });
  it("does not relax when an exact match exists", async () => {
    const u = await mk("nonveg", [], "Hyderabad");
    expect((searchRestaurants(u, { dish_query: "chicken biryani" }) as any).relaxed_from).toBeNull();
  });
});

import { databaseUrl } from "@/lib/db";
describe("database url discovery", () => {
  it("prefers DATABASE_URL, then POSTGRES_URL, then any prefixed pooled variable, never the unpooled one", () => {
    expect(databaseUrl({ DATABASE_URL: "a", POSTGRES_URL: "b" })).toBe("a");
    expect(databaseUrl({ POSTGRES_URL: "b" })).toBe("b");
    expect(databaseUrl({ STORAGE_DATABASE_URL_UNPOOLED: "x", STORAGE_DATABASE_URL: "c" })).toBe("c");
    expect(databaseUrl({ STORAGE_DATABASE_URL_UNPOOLED: "x" })).toBeUndefined();
    expect(databaseUrl({})).toBeUndefined();
  });
  it("relaxes through the cuisine filter too (no Biryani restaurants in Delhi)", async () => {
    const u = await mk("nonveg", [], "Delhi");
    const r = searchRestaurants(u, { cuisine: "Biryani", dish_query: "chicken biryani" }) as any;
    expect(r.relaxation).toBe("related");
    expect(r.total_matches).toBeGreaterThan(0);
    expect(r.restaurants[0].matching_dishes.some((d: any) => /chicken/i.test(d.name))).toBe(true);
  });
  it("never relaxes price or safety: unrelated fallback stays safe and within budget", async () => {
    const u = await mk("nonveg", ["shellfish"], "Chennai");
    const r = searchRestaurants(u, { dish_query: "prawn curry", max_price: 300 }) as any;
    expect(["unrelated", "related"]).toContain(r.relaxation);
    for (const x of r.restaurants) for (const d of x.matching_dishes) { expect(d.price).toBeLessThanOrEqual(300); expect(d.allergens).not.toContain("shellfish"); }
    if (r.relaxation === "unrelated") expect(r.note).toMatch(/Do not add/);
  });
  it("reports relaxation none for exact matches", async () => {
    const u = await mk("nonveg", [], "Hyderabad");
    expect((searchRestaurants(u, { dish_query: "chicken biryani" }) as any).relaxation).toBe("none");
  });
  it("hands over exactly one safe substitute for related relaxation, and none otherwise", async () => {
    const u = await mk("nonveg", ["dairy"], "Pune");
    const r = searchRestaurants(u, { dish_query: "chicken biryani" }) as any;
    expect(r.relaxation).toBe("related");
    expect(r.suggested_substitute).toBeTruthy();
    const d = dishes.find((x) => x.id === r.suggested_substitute.dish_id)!;
    expect(checkDish(u, d).ok).toBe(true);
    expect(restaurantById.get(d.restaurant_id)!.is_open).toBe(true);
    expect((searchRestaurants(u, { dish_query: "biryani" }) as any).suggested_substitute).toBeNull(); // unrelated: must ask, not add
    expect((searchRestaurants(await mk("nonveg", [], "Hyderabad"), { dish_query: "chicken biryani" }) as any).suggested_substitute).toBeNull();
  });
});
