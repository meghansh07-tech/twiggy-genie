// Provider-agnostic streaming chat with tool calling. Gemini and Groq both expose OpenAI-compatible endpoints,
// so one client covers the free tiers. Free tiers rate-limit hard, so this layer retries short waits and fails over.
export interface ToolCallMsg { id: string; type: "function"; function: { name: string; arguments: string }; extra_content?: any }
export interface ChatMsg { role: "system" | "user" | "assistant" | "tool"; content?: string | null; tool_calls?: ToolCallMsg[]; tool_call_id?: string; name?: string }
export interface ToolSpec { type: "function"; function: { name: string; description: string; parameters?: any } }
export type LlmEvent =
  | { type: "text"; delta: string }
  | { type: "tool_calls"; calls: { id: string; name: string; arguments: string; extra_content?: any }[] }
  | { type: "usage"; prompt: number; completion: number; provider: string; model: string };
export type LlmFn = (a: { messages: ChatMsg[]; tools: ToolSpec[] }) => AsyncGenerator<LlmEvent>;

export interface Provider { name: string; url: string; key: string; model: string }
/** GEMINI_MODEL may list several models, comma separated. Each Gemini model has its own free quota, so the list multiplies capacity. */
export function providersFromEnv(): Provider[] {
  const out: Provider[] = [];
  if (process.env.GEMINI_API_KEY) {
    for (const model of (process.env.GEMINI_MODEL || "gemini-3.5-flash-lite,gemini-3.1-flash-lite").split(",").map((m) => m.trim()).filter(Boolean))
      out.push({ name: "gemini", url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", key: process.env.GEMINI_API_KEY, model });
  }
  if (process.env.GROQ_API_KEY) out.push({ name: "groq", url: "https://api.groq.com/openai/v1/chat/completions", key: process.env.GROQ_API_KEY, model: process.env.GROQ_MODEL || "llama-3.3-70b-versatile" });
  if (process.env.OPENROUTER_API_KEY) out.push({ name: "openrouter", url: "https://openrouter.ai/api/v1/chat/completions", key: process.env.OPENROUTER_API_KEY, model: process.env.OPENROUTER_MODEL || "meta-llama/llama-3.3-70b-instruct:free" });
  return out;
}
export class NoProviderError extends Error {}
export class ProviderError extends Error { constructor(message: string, public status: number, public retryAfterMs?: number) { super(message); } }

const SKIP_SIG = { google: { thought_signature: "skip_thought_signature_validator" } };
/** Gemini 3 requires the thought signature of each function call to be sent back. Other providers must not see the field.
 *  `skipSignatures` is used after a failover: signatures from one model are not valid for another. */
export function prepareMessages(p: Provider, messages: ChatMsg[], skipSignatures = false): ChatMsg[] {
  return messages.map((m) => {
    if (!m.tool_calls) return m;
    return { ...m, tool_calls: m.tool_calls.map(({ extra_content, ...tc }) => (p.name === "gemini" ? { ...tc, extra_content: skipSignatures ? SKIP_SIG : extra_content ?? SKIP_SIG } : tc)) };
  });
}

function parseRetryAfter(res: Response, body: string): number | undefined {
  const h = Number(res.headers.get("retry-after"));
  if (Number.isFinite(h) && h > 0) return h * 1000;
  const m = /"retryDelay"\s*:\s*"([\d.]+)s"/.exec(body) ?? /retry in ([\d.]+)\s*s/i.exec(body);
  return m ? Math.ceil(Number(m[1]) * 1000) : undefined;
}

export async function* streamProvider(p: Provider, messages: ChatMsg[], tools: ToolSpec[], opts: { skipSignatures?: boolean } = {}): AsyncGenerator<LlmEvent> {
  const res = await fetch(p.url, {
    // A stuck provider must not hang the chat: abort, so the next provider (or an error message) takes over.
    signal: AbortSignal.timeout(Number(process.env.LLM_TIMEOUT_MS ?? 45000)),
    method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${p.key}` },
    body: JSON.stringify({ model: p.model, messages: prepareMessages(p, messages, opts.skipSignatures), stream: true, temperature: 0.2, ...(tools.length ? { tools, tool_choice: "auto" } : {}) }),
  });
  if (!res.ok || !res.body) {
    const body = await res.text();
    throw new ProviderError(`${p.name} ${res.status}: ${body.slice(0, 300)}`, res.status, parseRetryAfter(res, body) ?? (res.status === 503 ? 2000 : undefined));
  }
  const reader = res.body.getReader(), dec = new TextDecoder();
  const acc = new Map<number, { id: string; name: string; arguments: string; extra_content?: any }>();
  let buf = "", chars = 0, usage: { p: number; c: number } | null = null;
  const promptChars = JSON.stringify(messages).length;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      let j: any; try { j = JSON.parse(data); } catch { continue; }
      if (j.usage) usage = { p: j.usage.prompt_tokens ?? 0, c: j.usage.completion_tokens ?? 0 };
      const delta = j.choices?.[0]?.delta;
      if (!delta) continue;
      if (delta.content) { chars += delta.content.length; yield { type: "text", delta: delta.content }; }
      for (const [pos, tc] of (delta.tool_calls ?? []).entries()) {
        const idx = tc.index ?? pos;
        const cur: { id: string; name: string; arguments: string; extra_content?: any } = acc.get(idx) ?? { id: tc.id || `call_${Math.random().toString(36).slice(2, 10)}`, name: "", arguments: "" };
        if (tc.id) cur.id = tc.id;
        if (tc.extra_content) cur.extra_content = tc.extra_content; // Gemini 3 thought signature, must be echoed back
        if (tc.function?.name) { cur.name += tc.function.name; chars += tc.function.name.length; }
        if (tc.function?.arguments) { cur.arguments += tc.function.arguments; chars += tc.function.arguments.length; }
        acc.set(idx, cur);
      }
    }
  }
  if (acc.size) yield { type: "tool_calls", calls: [...acc.values()].map((c) => ({ ...c, arguments: c.arguments || "{}" })) };
  yield { type: "usage", prompt: usage?.p ?? Math.round(promptChars / 4), completion: usage?.c ?? Math.round(chars / 4), provider: p.name, model: p.model };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let lastCallAt = 0;
/** Optional pacing (LLM_MIN_INTERVAL_MS) so batch jobs like the eval stay under free-tier requests-per-minute. */
async function throttle() {
  const gap = Number(process.env.LLM_MIN_INTERVAL_MS ?? 0);
  if (!gap) return;
  const wait = lastCallAt + gap - Date.now();
  if (wait > 0) { await sleep(wait); (globalThis as any).__llmPaceMs = ((globalThis as any).__llmPaceMs ?? 0) + wait; }
  lastCallAt = Date.now();
}
const MAX_WAIT_MS = 15000;

/** For each configured provider/model in order: retry short rate-limit waits, otherwise fail over to the next one.
 *  Failover only happens if nothing has been streamed yet, so the user never sees a half answer from two models. */
export const defaultLlm: LlmFn = async function* ({ messages, tools }) {
  const providers = providersFromEnv();
  if (!providers.length) throw new NoProviderError("No LLM key configured. Set GEMINI_API_KEY (and optionally GROQ_API_KEY).");
  let lastErr: unknown;
  for (const [i, p] of providers.entries()) {
    for (let attempt = 0; attempt < 3; attempt++) {
      let started = false;
      try {
        await throttle();
        for await (const ev of streamProvider(p, messages, tools, { skipSignatures: i > 0 })) { started = true; yield ev; }
        return;
      } catch (e: any) {
        if (started) throw e;
        lastErr = e;
        const retryable = (e?.status === 429 || e?.status === 503) && e.retryAfterMs != null && e.retryAfterMs <= MAX_WAIT_MS && attempt < 2;
        if (!retryable) break;
        await sleep(e.retryAfterMs + 300);
      }
    }
  }
  throw lastErr;
};
