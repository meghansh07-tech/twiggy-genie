import { trackOrder } from "@/lib/commerce";
import { fail, requireUser, sseHeaders, sseLine } from "@/lib/http";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/** Live order tracking (G3): pushes a snapshot whenever status or ETA changes. The client reconnects if the order is still live. */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser(req);
    const { id } = await ctx.params;
    await trackOrder(user, id); // 404 early if not this user's order
    const enc = new TextEncoder();
    const stream = new ReadableStream({
      async start(ctrl) {
        let last = "";
        const t0 = Date.now();
        try {
          while (Date.now() - t0 < 55_000 && !req.signal.aborted) {
            const o = await trackOrder(user, id);
            const sig = `${o.status}:${o.eta_remaining_minutes}`;
            if (sig !== last) { ctrl.enqueue(enc.encode(sseLine({ type: "order", order: o }))); last = sig; }
            if (o.status === "DELIVERED" || o.status === "CANCELLED") { ctrl.enqueue(enc.encode(sseLine({ type: "end" }))); break; }
            await new Promise((r) => setTimeout(r, 1000));
          }
        } catch { /* client went away */ }
        ctrl.close();
      },
    });
    return new Response(stream, { headers: sseHeaders });
  } catch (e) { return fail(e); }
}
