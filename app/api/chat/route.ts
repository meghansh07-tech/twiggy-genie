import { runAgent } from "@/lib/agent";
import { fail, requireUser, sseHeaders, sseLine } from "@/lib/http";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req: Request) {
  try {
    const user = await requireUser(req);
    const body = await req.json().catch(() => ({}));
    const history = (Array.isArray(body.messages) ? body.messages : [])
      .filter((m: any) => (m?.role === "user" || m?.role === "assistant") && typeof m.content === "string")
      .map((m: any) => ({ role: m.role, content: String(m.content).slice(0, 2000) })).slice(-20);
    if (!history.some((m: any) => m.role === "user")) return Response.json({ error: "Send at least one user message." }, { status: 400 });
    const events = await runAgent({ user, history });
    const enc = new TextEncoder();
    const stream = new ReadableStream({
      async start(ctrl) {
        try { for await (const e of events) ctrl.enqueue(enc.encode(sseLine(e))); }
        catch (e: any) { console.error("[chat] stream failed:", e?.message ?? e); ctrl.enqueue(enc.encode(sseLine({ type: "error", message: e?.message ?? "stream failed" }))); }
        ctrl.close();
      },
    });
    return new Response(stream, { headers: sseHeaders });
  } catch (e) { return fail(e); }
}
