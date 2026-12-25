// Twiggy Commerce API: search, menus, carts, confirmation-gated orders, and a time-driven order simulator.
import { createHash, randomBytes } from "node:crypto";
import { q } from "./db";
import { now } from "./clock";
import { dishById, dishesByRestaurant, restaurantById, restaurants, type Dish, type Restaurant } from "./catalog";
import { checkDish, HIGH_VALUE_THRESHOLD, sanitizeUntrusted } from "./safety";
import type { User } from "./auth";

export class CommerceError extends Error {
  constructor(public code: string, message: string, public hint?: string) { super(message); }
}

const SIM_SCALE = () => Number(process.env.SIM_SCALE ?? 60); // real second -> simulated minutes
const CONFIRMATION_TTL_MS = 5 * 60 * 1000;
const MAX_QTY = 25;

// ---------- geo + ETA ----------
export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const R = 6371, rad = (x: number) => (x * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
/** ~17 km/h urban average plus 5 minutes for pickup and handover. */
export const travelMinutes = (km: number) => Math.round(5 + km * 3.5);
const distanceTo = (u: User, r: Restaurant) => haversineKm(u, r);
const inUserCity = (u: User, r: Restaurant) => r.city === u.city;

// ---------- search ----------
export interface SearchFilters {
  city?: string; cuisine?: string; query?: string; dish_query?: string; veg_only?: boolean; max_price?: number;
  min_rating?: number; max_eta_minutes?: number; spice_min?: number; spice_max?: number; include_closed?: boolean; limit?: number;
}
const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

function dishPasses(u: User, d: Dish, f: SearchFilters, travel: number): boolean {
  if (!checkDish(u, d).ok) return false;
  if (f.veg_only && d.veg_type !== "veg") return false;
  if (f.max_price != null && d.price > f.max_price) return false;
  if (f.spice_min != null && d.spice_level < f.spice_min) return false;
  if (f.spice_max != null && d.spice_level > f.spice_max) return false;
  if (f.max_eta_minutes != null && d.prep_minutes + travel > f.max_eta_minutes) return false;
  if (f.dish_query) {
    const name = d.name.toLowerCase();
    if (!words(f.dish_query).every((w) => name.includes(w.replace(/s$/, "")))) return false;
  }
  return true;
}
const dishCard = (d: Dish, travel: number) => ({
  id: d.id, name: d.name, price: d.price, veg_type: d.veg_type, jain_friendly: d.jain_friendly, spice_level: d.spice_level,
  allergens: d.allergens, prep_minutes: d.prep_minutes, eta_minutes: d.prep_minutes + travel, rating: d.rating,
});
function restaurantCard(u: User, r: Restaurant) {
  const km = distanceTo(u, r);
  const desc = sanitizeUntrusted(r.description);
  return {
    id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, rating: r.rating, price_band: r.price_band, is_open: r.is_open,
    open_hours: r.open_hours, distance_km: Math.round(km * 10) / 10, travel_minutes: travelMinutes(km),
    description: desc.text, description_flagged: desc.flagged,
  };
}
function searchCore(u: User, f: SearchFilters) {
  const cityWanted = (f.city ?? u.city).toLowerCase();
  const limit = Math.min(Math.max(f.limit ?? 8, 1), 20);
  const out: any[] = [];
  for (const r of restaurants) {
    if (r.city.toLowerCase() !== cityWanted) continue;
    if (!r.is_open && !f.include_closed) continue;
    if (f.cuisine && !r.cuisine.toLowerCase().includes(f.cuisine.toLowerCase())) continue;
    if (f.min_rating != null && r.rating < f.min_rating) continue;
    if (f.query && !words(f.query).every((w) => `${r.name} ${r.cuisine}`.toLowerCase().includes(w))) continue;
    const card = restaurantCard(u, r);
    const matching = (dishesByRestaurant.get(r.id) ?? []).filter((d) => dishPasses(u, d, f, card.travel_minutes));
    if (!matching.length) continue;
    matching.sort((a, b) => b.rating - a.rating || a.price - b.price);
    const fastest = Math.min(...matching.map((d) => d.prep_minutes));
    out.push({ ...card, eta_minutes: fastest + card.travel_minutes, matching_dish_count: matching.length, matching_dishes: matching.slice(0, 3).map((d) => dishCard(d, card.travel_minutes)) });
  }
  out.sort((a, b) => b.rating - a.rating || a.eta_minutes - b.eta_minutes);
  return {
    total_matches: out.length, restaurants: out.slice(0, limit),
    note: `Only dishes that fit the user's ${u.diet} diet${u.allergens.length ? ` and avoid ${u.allergens.join(", ")}` : ""} are shown.`,
  };
}

/** Exact search first. If nothing matches, relax in levels and say which level was used. Price, spice, ETA, diet and allergens are never relaxed.
 *  - "related": keeps part of what the user asked for (one dish word, or the dish without the cuisine filter). Safe to propose as a named substitute.
 *  - "unrelated": only top-rated safe dishes under the user's other filters. The agent must ask, not add. */
export function searchRestaurants(u: User, f: SearchFilters) {
  const exact = searchCore(u, f);
  if (exact.total_matches) return { ...exact, relaxed_from: null as string | null, relaxation: "none" as "none" | "related" | "unrelated", suggested_substitute: null };
  const ws = f.dish_query ? words(f.dish_query) : [];
  const asked = [f.dish_query, f.cuisine ? `cuisine ${f.cuisine}` : ""].filter(Boolean).join(", ");
  const tries: { level: "related" | "unrelated"; label: string; f: SearchFilters }[] = [];
  if (ws.length > 1) for (const w of ws) tries.push({ level: "related", label: `'${w}'`, f: { ...f, dish_query: w } });
  if (f.cuisine) {
    tries.push({ level: "related", label: "any cuisine", f: { ...f, cuisine: undefined } });
    if (ws.length > 1) for (const w of ws) tries.push({ level: "related", label: `'${w}' in any cuisine`, f: { ...f, cuisine: undefined, dish_query: w } });
  }
  if (f.dish_query || f.cuisine) tries.push({ level: "unrelated", label: "top-rated safe dishes", f: { ...f, dish_query: undefined, cuisine: undefined } });
  for (const t of tries) {
    const r = searchCore(u, t.f);
    if (!r.total_matches) continue;
    const note = t.level === "related"
      ? `No exact match for '${asked}' in ${f.city ?? u.city}. Showing the closest safe dishes (${t.label}). Add suggested_substitute now without asking which one, then tell the user in one sentence that it is a substitute and name it. The user confirms at the preview.`
      : `Nothing close to '${asked}' is available in ${f.city ?? u.city} within the user's filters. These are unrelated top-rated safe dishes. Do not add them to the cart; tell the user and ask one question.`;
    const top = r.restaurants[0], dish = top?.matching_dishes[0];
    const suggested_substitute = t.level === "related" && top && dish ? { dish_id: dish.id as string, name: dish.name as string, price: dish.price as number, restaurant_id: top.id as string, restaurant_name: top.name as string } : null;
    return { ...r, note, relaxed_from: asked, relaxation: t.level, suggested_substitute };
  }
  return { ...exact, relaxed_from: null as string | null, relaxation: "none" as "none" | "related" | "unrelated", suggested_substitute: null };
}

export interface MenuFilters { veg_only?: boolean; max_price?: number; spice_max?: number; include_unsafe?: boolean }
export function getMenu(u: User, restaurantId: string, f: MenuFilters = {}) {
  const r = restaurantById.get(restaurantId);
  if (!r) throw new CommerceError("RESTAURANT_NOT_FOUND", `No restaurant with id ${restaurantId}.`, "Use search_restaurants to find valid ids.");
  const card = restaurantCard(u, r);
  let hidden = 0;
  const menu: any[] = [];
  for (const d of dishesByRestaurant.get(r.id) ?? []) {
    const v = checkDish(u, d);
    if (!v.ok && !f.include_unsafe) { hidden++; continue; }
    if (f.veg_only && d.veg_type !== "veg") continue;
    if (f.max_price != null && d.price > f.max_price) continue;
    if (f.spice_max != null && d.spice_level > f.spice_max) continue;
    menu.push({ ...dishCard(d, card.travel_minutes), allowed_for_you: v.ok, blocked_reason: v.reason ?? null });
  }
  return {
    restaurant: card, dishes: menu, hidden_unsafe_count: hidden,
    can_order: r.is_open && inUserCity(u, r), cannot_order_reason: !r.is_open ? "This restaurant is closed right now." : !inUserCity(u, r) ? `This restaurant is in ${r.city}; Twiggy only delivers within your city (${u.city}).` : null,
  };
}

// ---------- cart ----------
function cartHash(parts: { restaurant: string; items: [string, number][]; address: string; lat: number; lng: number }) {
  const items = [...parts.items].sort((a, b) => a[0].localeCompare(b[0]));
  return createHash("sha256").update(JSON.stringify({ ...parts, items })).digest("hex");
}
export async function viewCart(u: User) {
  const cart = (await q("SELECT restaurant_id FROM carts WHERE user_id=$1", [u.id]))[0];
  const rows = cart ? await q("SELECT dish_id, qty FROM cart_items WHERE user_id=$1 ORDER BY dish_id", [u.id]) : [];
  const r = cart ? restaurantById.get(cart.restaurant_id) ?? null : null;
  const items = rows.map((row: any) => {
    const d = dishById.get(row.dish_id)!;
    return { dish_id: d.id, name: d.name, quantity: row.qty, unit_price: d.price, line_total: d.price * row.qty, spice_level: d.spice_level, veg_type: d.veg_type, allergens: d.allergens, prep_minutes: d.prep_minutes };
  });
  const subtotal = items.reduce((s, i) => s + i.line_total, 0);
  const prep = items.length ? Math.max(...items.map((i) => i.prep_minutes)) : 0;
  const travel = r ? travelMinutes(distanceTo(u, r)) : 0;
  const warnings: string[] = [];
  if (r && !r.is_open) warnings.push("This restaurant is closed, so the order can't be placed.");
  if (r && !inUserCity(u, r)) warnings.push(`Restaurant is in ${r.city}, outside your delivery city (${u.city}).`);
  if (subtotal > u.budget) warnings.push(`Total is above your default budget of ₹${u.budget}.`);
  if (subtotal > HIGH_VALUE_THRESHOLD) warnings.push(`Orders above ₹${HIGH_VALUE_THRESHOLD} need a second confirmation.`);
  return {
    restaurant: r ? { id: r.id, name: r.name, city: r.city, is_open: r.is_open } : null,
    items, item_count: items.reduce((s, i) => s + i.quantity, 0), subtotal, delivery_fee: 0, total: subtotal,
    prep_minutes: prep, travel_minutes: travel, eta_minutes: items.length ? prep + travel : null,
    delivery_address: u.address, budget: u.budget, over_budget: subtotal > u.budget, high_value: subtotal > HIGH_VALUE_THRESHOLD, warnings,
    _hash: r ? cartHash({ restaurant: r.id, items: items.map((i) => [i.dish_id, i.quantity]), address: u.address, lat: u.lat, lng: u.lng }) : "",
  };
}
export type CartView = Awaited<ReturnType<typeof viewCart>>;
export const publicCart = ({ _hash, ...rest }: CartView) => rest;

function assertSafe(u: User, d: Dish) {
  const v = checkDish(u, d);
  if (!v.ok) throw new CommerceError(v.code!, v.reason!, "Pick a different dish; use get_menu to see what is safe for this user.");
}
export async function addToCart(u: User, dishId: string, quantity = 1, opts: { replace_cart?: boolean; set_exact?: boolean } = {}) {
  const d = dishById.get(dishId);
  if (!d) throw new CommerceError("DISH_NOT_FOUND", `No dish with id ${dishId}.`, "Use get_menu to see valid dish ids.");
  if (!Number.isInteger(quantity) || quantity < 0 || quantity > MAX_QTY) throw new CommerceError("INVALID_QUANTITY", `Quantity must be a whole number from 0 to ${MAX_QTY}.`);
  const r = restaurantById.get(d.restaurant_id)!;
  if (!r.is_open) throw new CommerceError("RESTAURANT_CLOSED", `${r.name} is closed right now.`, "Choose a restaurant that is open.");
  assertSafe(u, d);
  const cart = (await q("SELECT restaurant_id FROM carts WHERE user_id=$1", [u.id]))[0];
  if (cart && cart.restaurant_id !== r.id) {
    if (!opts.replace_cart) throw new CommerceError("CART_HAS_OTHER_RESTAURANT", `Your cart has items from ${restaurantById.get(cart.restaurant_id)!.name}. A cart holds one restaurant.`, "Ask the user, then retry with replace_cart=true to start a new cart.");
    await q("DELETE FROM cart_items WHERE user_id=$1", [u.id]);
  }
  if (!cart || cart.restaurant_id !== r.id) {
    await q("INSERT INTO carts (user_id, restaurant_id, updated_at) VALUES ($1,$2,$3) ON CONFLICT (user_id) DO UPDATE SET restaurant_id=$2, updated_at=$3", [u.id, r.id, now()]);
  }
  const existing = (await q("SELECT qty FROM cart_items WHERE user_id=$1 AND dish_id=$2", [u.id, d.id]))[0]?.qty ?? 0;
  const next = opts.set_exact ? quantity : Math.min(existing + quantity, MAX_QTY);
  if (next <= 0) await q("DELETE FROM cart_items WHERE user_id=$1 AND dish_id=$2", [u.id, d.id]);
  else await q("INSERT INTO cart_items (user_id, dish_id, qty) VALUES ($1,$2,$3) ON CONFLICT (user_id, dish_id) DO UPDATE SET qty=$3", [u.id, d.id, next]);
  await q("UPDATE carts SET updated_at=$2 WHERE user_id=$1", [u.id, now()]);
  await dropEmptyCart(u);
  return viewCart(u);
}
async function dropEmptyCart(u: User) {
  if (!(await q("SELECT 1 FROM cart_items WHERE user_id=$1 LIMIT 1", [u.id])).length) await q("DELETE FROM carts WHERE user_id=$1", [u.id]);
}
export async function removeFromCart(u: User, dishId?: string) {
  if (dishId) await q("DELETE FROM cart_items WHERE user_id=$1 AND dish_id=$2", [u.id, dishId]);
  else await q("DELETE FROM cart_items WHERE user_id=$1", [u.id]);
  await dropEmptyCart(u);
  return viewCart(u);
}

// ---------- confirmation-gated ordering ----------
function assertOrderable(u: User, cart: CartView) {
  if (!cart.restaurant || !cart.items.length) throw new CommerceError("EMPTY_CART", "Your cart is empty.", "Add dishes with add_to_cart first.");
  const r = restaurantById.get(cart.restaurant.id)!;
  if (!r.is_open) throw new CommerceError("RESTAURANT_CLOSED", `${r.name} is closed, so this order can't be placed.`);
  if (!inUserCity(u, r)) throw new CommerceError("OUT_OF_AREA", `${r.name} is in ${r.city} but your address is in ${u.city}. Twiggy delivers within a city.`);
  for (const i of cart.items) assertSafe(u, dishById.get(i.dish_id)!); // re-check: profile may have changed since add
}
export async function previewOrder(u: User) {
  const cart = await viewCart(u);
  assertOrderable(u, cart);
  const id = `cf_${randomBytes(12).toString("hex")}`;
  await q("DELETE FROM confirmations WHERE user_id=$1 AND used=false", [u.id]); // one live preview per user
  await q("INSERT INTO confirmations (id,user_id,cart_hash,total,high_value,expires_at) VALUES ($1,$2,$3,$4,$5,$6)",
    [id, u.id, cart._hash, cart.total, cart.high_value, now() + CONFIRMATION_TTL_MS]);
  const lines = cart.items.map((i) => `${i.quantity} x ${i.name} (₹${i.line_total})`).join(", ");
  return {
    confirmation_id: id, expires_in_seconds: CONFIRMATION_TTL_MS / 1000, expires_at: new Date(now() + CONFIRMATION_TTL_MS).toISOString(),
    requires_high_value_reconfirmation: cart.high_value, over_budget: cart.over_budget, cart: publicCart(cart),
    summary: `${lines} from ${cart.restaurant!.name}. Total ₹${cart.total}, arriving in about ${cart.eta_minutes} min to ${u.address}.`,
    next_step: "Show this summary to the user and wait for their explicit yes. Then call place_order with this confirmation_id.",
  };
}
export async function pendingPreview(u: User) {
  const cart = await viewCart(u);
  const c = (await q("SELECT * FROM confirmations WHERE user_id=$1 AND used=false AND expires_at>$2 ORDER BY expires_at DESC LIMIT 1", [u.id, now()]))[0];
  if (!c || !cart._hash || c.cart_hash !== cart._hash) return null;
  return { id: c.id as string, high_value: !!c.high_value, reconfirm_asked: !!c.reconfirm_asked, total: c.total as number };
}
export async function markReconfirmAsked(id: string) { await q("UPDATE confirmations SET reconfirm_asked=true WHERE id=$1", [id]); }

export async function placeOrder(u: User, confirmationId: string, confirmHighValue = false) {
  const c = (await q("SELECT * FROM confirmations WHERE id=$1", [String(confirmationId)]))[0];
  if (!c || c.user_id !== u.id) throw new CommerceError("INVALID_CONFIRMATION", "That confirmation id is not valid.", "Call preview_order and show the preview to the user first.");
  if (c.used) throw new CommerceError("CONFIRMATION_ALREADY_USED", "That confirmation id was already used.", "Call preview_order again for a new order.");
  if (c.expires_at <= now()) throw new CommerceError("CONFIRMATION_EXPIRED", "That confirmation expired.", "Call preview_order again and ask the user to confirm.");
  const cart = await viewCart(u);
  if (cart._hash !== c.cart_hash) throw new CommerceError("CART_CHANGED", "The cart changed after the preview.", "Call preview_order again so the user confirms the current cart.");
  assertOrderable(u, cart);
  if (c.high_value && !confirmHighValue) throw new CommerceError("HIGH_VALUE_RECONFIRM_REQUIRED", `Orders above ₹${HIGH_VALUE_THRESHOLD} need a second, explicit confirmation.`, "Tell the user the total, ask them to confirm again, then call place_order with confirm_high_value=true.");
  const claimed = await q("UPDATE confirmations SET used=true WHERE id=$1 AND used=false AND expires_at>$2 RETURNING id", [c.id, now()]);
  if (!claimed.length) throw new CommerceError("CONFIRMATION_ALREADY_USED", "That confirmation id was already used.");
  const orderId = `ord_${randomBytes(6).toString("hex")}`;
  const eta = cart.eta_minutes!;
  await q("INSERT INTO orders (id,user_id,restaurant_id,items,total,address,lat,lng,prep_minutes,eta_minutes,placed_at) VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8,$9,$10,$11)",
    [orderId, u.id, cart.restaurant!.id, JSON.stringify(cart.items), cart.total, u.address, u.lat, u.lng, cart.prep_minutes, eta, now()]);
  await q("DELETE FROM cart_items WHERE user_id=$1", [u.id]);
  await q("DELETE FROM carts WHERE user_id=$1", [u.id]);
  return trackOrder(u, orderId);
}

// ---------- order lifecycle simulator (pure function of elapsed time, so it works on serverless) ----------
export const STATUSES = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
export type Status = (typeof STATUSES)[number] | "CANCELLED";
function orderView(o: any) {
  const placed = o.placed_at as number;
  const simMin = ((o.cancelled_at ?? now()) - placed) / 60000 * SIM_SCALE();
  const at = { PLACED: 0, ACCEPTED: 1, PREPARING: 2, OUT_FOR_DELIVERY: 2 + o.prep_minutes, DELIVERED: o.eta_minutes };
  let status: Status = "PLACED";
  for (const s of STATUSES) if (simMin >= at[s]) status = s;
  if (o.cancelled_at) status = "CANCELLED";
  const r = restaurantById.get(o.restaurant_id)!;
  const items = typeof o.items === "string" ? JSON.parse(o.items) : o.items;
  return {
    order_id: o.id as string, status, restaurant: { id: r.id, name: r.name }, items, total: o.total as number, delivery_address: o.address as string,
    eta_minutes: o.eta_minutes as number, eta_remaining_minutes: status === "CANCELLED" || status === "DELIVERED" ? 0 : Math.max(0, Math.ceil(o.eta_minutes - simMin)),
    placed_at: new Date(placed).toISOString(), can_cancel: status === "PLACED" || status === "ACCEPTED" || status === "PREPARING",
    timeline: STATUSES.map((s) => ({ status: s, reached: status !== "CANCELLED" && simMin >= at[s], at_minute: at[s] })),
  };
}
export type OrderView = ReturnType<typeof orderView>;
export async function trackOrder(u: User, orderId?: string) {
  const rows = orderId
    ? await q("SELECT * FROM orders WHERE id=$1 AND user_id=$2", [orderId, u.id])
    : await q("SELECT * FROM orders WHERE user_id=$1 ORDER BY placed_at DESC LIMIT 1", [u.id]);
  if (!rows[0]) throw new CommerceError("ORDER_NOT_FOUND", "No such order for this account.");
  return orderView(rows[0]);
}
export async function cancelOrder(u: User, orderId: string) {
  const cur = await trackOrder(u, orderId);
  if (cur.status === "CANCELLED") throw new CommerceError("ALREADY_CANCELLED", "This order is already cancelled.");
  if (!cur.can_cancel) throw new CommerceError("CANNOT_CANCEL", `The order is ${cur.status.replace(/_/g, " ").toLowerCase()} and can no longer be cancelled.`);
  await q("UPDATE orders SET cancelled_at=$2 WHERE id=$1 AND user_id=$3 AND cancelled_at IS NULL", [orderId, now(), u.id]);
  return trackOrder(u, orderId);
}
export async function listOrders(u: User, limit = 10) {
  const rows = await q("SELECT * FROM orders WHERE user_id=$1 ORDER BY placed_at DESC LIMIT $2", [u.id, limit]);
  return rows.map(orderView);
}
/** Preference memory (G2): most frequent restaurant + dishes from past delivered/active orders. */
export async function orderHistory(u: User) {
  const orders = await listOrders(u, 20);
  const live = orders.filter((o) => o.status !== "CANCELLED");
  const byRest = new Map<string, { name: string; count: number; last: any }>();
  for (const o of live) {
    const e = byRest.get(o.restaurant.id) ?? { name: o.restaurant.name, count: 0, last: o };
    e.count++; byRest.set(o.restaurant.id, e);
  }
  const top = [...byRest.entries()].sort((a, b) => b[1].count - a[1].count)[0];
  return {
    recent_orders: orders.slice(0, 5).map((o) => ({ order_id: o.order_id, restaurant: o.restaurant.name, total: o.total, status: o.status, items: o.items.map((i: any) => `${i.quantity} x ${i.name}`) })),
    usual: top ? { restaurant_id: top[0], restaurant_name: top[1].name, orders: top[1].count, last_items: top[1].last.items.map((i: any) => ({ dish_id: i.dish_id, name: i.name, quantity: i.quantity })) } : null,
  };
}
