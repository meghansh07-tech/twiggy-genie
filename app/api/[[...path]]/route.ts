// Twiggy Commerce REST API. Thin wrappers over lib/commerce.ts, the same logic the MCP tools use.
import { HttpError, logIn, signUp, updateProfile } from "@/lib/auth";
import { addToCart, cancelOrder, getMenu, listOrders, placeOrder, previewOrder, publicCart, removeFromCart, searchRestaurants, trackOrder, viewCart } from "@/lib/commerce";
import { fail, requireUser } from "@/lib/http";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const num = (v: string | null) => (v == null || v === "" ? undefined : Number(v));
const bool = (v: string | null) => (v == null ? undefined : v === "true" || v === "1");
const str = (v: string | null) => v ?? undefined;

async function route(req: Request, ctx: { params: Promise<{ path?: string[] }> }): Promise<Response> {
  try {
    const p = "/" + ((await ctx.params).path ?? []).join("/");
    const m = req.method, url = new URL(req.url), sp = url.searchParams;
    const body = async () => (await req.json().catch(() => ({}))) as any;
    let hit: RegExpMatchArray | null;

    if (m === "POST" && p === "/auth/signup") { const b = await body(); const r = await signUp(b.email, b.password, b); return Response.json(r, { status: 201 }); }
    if (m === "POST" && p === "/auth/login") { const b = await body(); return Response.json(await logIn(b.email, b.password)); }
    if (m === "GET" && p === "/health") return Response.json({ ok: true });

    const user = await requireUser(req);
    if (m === "GET" && p === "/me") return Response.json({ user });
    if (m === "PUT" && p === "/me") return Response.json({ user: await updateProfile(user, await body()) });
    if (m === "GET" && p === "/restaurants")
      return Response.json(searchRestaurants(user, { city: str(sp.get("city")), cuisine: str(sp.get("cuisine")), query: str(sp.get("q")), dish_query: str(sp.get("dish")), veg_only: bool(sp.get("veg")), max_price: num(sp.get("max_price")), min_rating: num(sp.get("min_rating")), max_eta_minutes: num(sp.get("max_eta")), spice_min: num(sp.get("spice_min")), spice_max: num(sp.get("spice_max")), include_closed: bool(sp.get("include_closed")), limit: num(sp.get("limit")) }));
    if (m === "GET" && (hit = p.match(/^\/restaurants\/([^/]+)\/menu$/))) return Response.json(getMenu(user, hit[1], { veg_only: bool(sp.get("veg")), max_price: num(sp.get("max_price")), spice_max: num(sp.get("spice_max")), include_unsafe: bool(sp.get("include_unsafe")) }));
    if (m === "GET" && p === "/cart") return Response.json(publicCart(await viewCart(user)));
    if (m === "POST" && p === "/cart/items") { const b = await body(); return Response.json(publicCart(await addToCart(user, String(b.dish_id), b.quantity ?? 1, { replace_cart: b.replace_cart, set_exact: b.set_exact }))); }
    if (m === "DELETE" && (hit = p.match(/^\/cart\/items\/([^/]+)$/))) return Response.json(publicCart(await removeFromCart(user, hit[1])));
    if (m === "DELETE" && p === "/cart") return Response.json(publicCart(await removeFromCart(user)));
    if (m === "POST" && p === "/orders/preview") return Response.json(await previewOrder(user));
    if (m === "POST" && p === "/orders") { const b = await body(); return Response.json(await placeOrder(user, String(b.confirmation_id ?? ""), b.confirm_high_value === true), { status: 201 }); }
    if (m === "GET" && p === "/orders") return Response.json({ orders: await listOrders(user) });
    if (m === "GET" && (hit = p.match(/^\/orders\/([^/]+)$/))) return Response.json(await trackOrder(user, hit[1]));
    if (m === "POST" && (hit = p.match(/^\/orders\/([^/]+)\/cancel$/))) return Response.json(await cancelOrder(user, hit[1]));
    throw new HttpError(404, "No such endpoint.");
  } catch (e) { return fail(e); }
}
export { route as GET, route as POST, route as PUT, route as DELETE };
