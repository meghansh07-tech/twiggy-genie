"use client";
export const TOKEN_KEY = "twiggy_token";
export const getToken = () => (typeof window === "undefined" ? null : localStorage.getItem(TOKEN_KEY));
export const setToken = (t: string | null) => (t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY));

const msgOf = (j: any) => (typeof j?.error === "string" ? j.error : j?.error?.message ?? "Request failed");
export async function api<T = any>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: opts.method ?? (opts.body ? "POST" : "GET"),
    headers: { "content-type": "application/json", ...(getToken() ? { authorization: `Bearer ${getToken()}` } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(msgOf(j)), { status: res.status });
  return j as T;
}
export async function* sse(path: string, init: RequestInit = {}): AsyncGenerator<any> {
  const res = await fetch(path, { ...init, headers: { "content-type": "application/json", authorization: `Bearer ${getToken()}`, ...(init.headers ?? {}) } });
  if (!res.ok || !res.body) throw Object.assign(new Error(msgOf(await res.json().catch(() => ({})))), { status: res.status });
  const r = res.body.getReader(), d = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await r.read();
    if (done) break;
    buf += d.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
      if (chunk.startsWith("data:")) yield JSON.parse(chunk.slice(5));
    }
  }
}
export const CITY_LIST = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];
export const ALLERGEN_LIST = ["peanut", "tree_nut", "dairy", "gluten", "soy", "egg", "shellfish"];
export const DIET_LIST: { id: string; label: string; hint: string }[] = [
  { id: "veg", label: "Veg", hint: "No egg, no meat" }, { id: "jain", label: "Jain", hint: "Veg, no root veg" },
  { id: "eggetarian", label: "Eggetarian", hint: "Veg and egg" }, { id: "nonveg", label: "Non-veg", hint: "Everything" },
];
export const pretty = (s: string) => s.replace(/_/g, " ");
