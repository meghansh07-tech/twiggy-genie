import { describe, it, expect, vi, afterEach } from "vitest";
import { prepareMessages, streamProvider, type ChatMsg, type Provider } from "@/lib/llm";

const gemini: Provider = { name: "gemini", url: "http://x/g", key: "k", model: "m" };
const groq: Provider = { name: "groq", url: "http://x/q", key: "k", model: "m" };
afterEach(() => vi.unstubAllGlobals());

const sse = (...chunks: object[]) => new Response(new ReadableStream({ start(c) { const e = new TextEncoder(); for (const ch of chunks) c.enqueue(e.encode(`data: ${JSON.stringify(ch)}\n\n`)); c.enqueue(e.encode("data: [DONE]\n\n")); c.close(); } }), { status: 200 });

describe("Gemini 3 thought signatures", () => {
  it("captures extra_content from streamed tool calls so it can be echoed back", async () => {
    const sig = { google: { thought_signature: "abc123" } };
    vi.stubGlobal("fetch", vi.fn(async () => sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "view_cart", arguments: "{}" }, extra_content: sig }] } }] })));
    const out: any[] = [];
    for await (const e of streamProvider(gemini, [{ role: "user", content: "hi" }], [])) out.push(e);
    expect(out.find((e) => e.type === "tool_calls").calls[0].extra_content).toEqual(sig);
  });
  it("echoes real signatures to Gemini, supplies the documented skip value when missing, and hides the field from other providers", () => {
    const real = { google: { thought_signature: "real" } };
    const msgs: ChatMsg[] = [
      { role: "assistant", content: null, tool_calls: [{ id: "a", type: "function", function: { name: "x", arguments: "{}" }, extra_content: real }, { id: "b", type: "function", function: { name: "y", arguments: "{}" } }] },
    ];
    const g = prepareMessages(gemini, msgs)[0].tool_calls!;
    expect(g[0].extra_content).toEqual(real);
    expect(g[1].extra_content).toEqual({ google: { thought_signature: "skip_thought_signature_validator" } });
    for (const c of prepareMessages(groq, msgs)[0].tool_calls!) expect(c.extra_content).toBeUndefined();
  });
  it("sends the prepared messages in the request body", async () => {
    let body: any;
    vi.stubGlobal("fetch", vi.fn(async (_u: string, init: any) => { body = JSON.parse(init.body); return sse({ choices: [{ delta: { content: "ok" } }] }); }));
    const msgs: ChatMsg[] = [{ role: "assistant", content: null, tool_calls: [{ id: "a", type: "function", function: { name: "x", arguments: "{}" } }] }, { role: "tool", tool_call_id: "a", name: "x", content: "{}" }];
    for await (const _ of streamProvider(gemini, msgs, [])) { /* drain */ }
    expect(body.messages[0].tool_calls[0].extra_content.google.thought_signature).toBeTruthy();
  });
});

import { defaultLlm } from "@/lib/llm";
describe("rate limit handling", () => {
  const prev = { ...process.env };
  afterEach(() => { process.env = { ...prev }; });
  const run = async () => { const out: any[] = []; for await (const e of defaultLlm({ messages: [{ role: "user", content: "hi" }], tools: [] })) out.push(e); return out; };
  const rl = (delay: string) => new Response(JSON.stringify({ error: { code: 429, details: [{ retryDelay: delay }] } }).replace(/"retryDelay":/, '"retryDelay":'), { status: 429 });
  const ok = () => sse({ choices: [{ delta: { content: "ok" } }] });

  it("waits out a short 429 and retries the same model", async () => {
    process.env.GEMINI_API_KEY = "k"; process.env.GEMINI_MODEL = "m1"; delete process.env.GROQ_API_KEY;
    const f = vi.fn().mockResolvedValueOnce(rl("0.1s")).mockResolvedValueOnce(ok());
    vi.stubGlobal("fetch", f);
    expect((await run()).some((e) => e.type === "text")).toBe(true);
    expect(f).toHaveBeenCalledTimes(2);
  });
  it("fails over to the next Gemini model immediately when the wait is long", async () => {
    process.env.GEMINI_API_KEY = "k"; process.env.GEMINI_MODEL = "m1,m2"; delete process.env.GROQ_API_KEY;
    const bodies: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_u: string, init: any) => { bodies.push(JSON.parse(init.body).model); return bodies.length === 1 ? rl("45s") : ok(); }));
    const out = await run();
    expect(bodies).toEqual(["m1", "m2"]);
    expect(out.find((e) => e.type === "usage").model).toBe("m2");
  });
  it("surfaces the error when every provider is rate limited", async () => {
    process.env.GEMINI_API_KEY = "k"; process.env.GEMINI_MODEL = "m1"; delete process.env.GROQ_API_KEY;
    vi.stubGlobal("fetch", vi.fn(async () => rl("45s")));
    await expect(run()).rejects.toThrow(/429/);
  });
});
