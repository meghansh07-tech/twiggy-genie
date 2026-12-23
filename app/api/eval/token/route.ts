import { createEvalUser, HttpError } from "@/lib/auth";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Contract: POST {diet, allergens, city, budget} -> {token}. Creates a fresh user; token works as the MCP bearer token. */
export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const { token } = await createEvalUser(body ?? {});
    return Response.json({ token });
  } catch (e) {
    if (e instanceof HttpError) return Response.json({ error: e.message }, { status: e.status });
    throw e;
  }
}
