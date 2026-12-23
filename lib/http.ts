import { authenticate, bearer, HttpError, type User } from "./auth";
import { CommerceError } from "./commerce";

export async function requireUser(req: Request): Promise<User> {
  const u = await authenticate(bearer(req));
  if (!u) throw new HttpError(401, "Log in to continue.");
  return u;
}
export function fail(e: unknown): Response {
  if (e instanceof HttpError) return Response.json({ error: e.message }, { status: e.status });
  if (e instanceof CommerceError) return Response.json({ error: { code: e.code, message: e.message, hint: e.hint ?? null } }, { status: e.code.endsWith("NOT_FOUND") ? 404 : 409 });
  console.error(e);
  return Response.json({ error: "Something went wrong on our side. Try again." }, { status: 500 });
}
export const sseHeaders = { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform", connection: "keep-alive", "x-accel-buffering": "no" };
export const sseLine = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;
