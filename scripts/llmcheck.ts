/**
 * Checks your LLM setup the way the app uses it.   Run:  npx tsx --env-file-if-exists=.env.local scripts/llmcheck.ts
 * 1) lists the Gemini models your key can use  2) plain reply  3) tool call  4) tool result round trip
 */
import { providersFromEnv, streamProvider, type ChatMsg, type Provider } from "../lib/llm";
import { toSpecs } from "../lib/agent";

async function run(p: Provider, label: string, messages: ChatMsg[], tools: ReturnType<typeof toSpecs>) {
  console.log(`  ...  testing ${label} (waits up to 45s)`);
  try {
    let text = "", calls: any[] = [];
    for await (const ev of streamProvider(p, messages, tools)) { if (ev.type === "text") text += ev.delta; if (ev.type === "tool_calls") calls = ev.calls; }
    console.log(`  OK   ${label}: ${calls.length ? "tool call -> " + calls.map((c) => `${c.name}(${c.arguments})`).join(", ") : JSON.stringify(text.slice(0, 120))}`);
    return calls;
  } catch (e: any) { console.log(`  FAIL ${label}: ${String(e.message).slice(0, 500)}`); return null; }
}
(async () => {
  const ps = providersFromEnv();
  if (!ps.length) { console.log("No key found. Check that .env.local exists in this folder and has GEMINI_API_KEY=yourkey (no quotes, no spaces)."); return; }
  for (const p of ps) {
    console.log(`\n== ${p.name}  model: ${p.model}`);
    if (p.name === "gemini") {
      const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200", { headers: { "x-goog-api-key": p.key } }).catch((e) => ({ ok: false, status: 0, text: async () => String(e) }) as any);
      if (r.ok) {
        const names = ((await r.json()).models ?? []).filter((m: any) => (m.supportedGenerationMethods ?? []).includes("generateContent")).map((m: any) => String(m.name).replace("models/", "")).filter((n: string) => /flash/i.test(n));
        console.log(`  Key is valid. Flash models it can use:\n    ${names.join("\n    ")}\n  Put one of these in .env.local as GEMINI_MODEL=<name> if the current model fails below.`);
      } else console.log(`  FAIL listing models (HTTP ${r.status}): ${(await r.text()).slice(0, 300)}\n  A 400 or 403 here usually means the key is wrong, expired, or has stray spaces or quotes.`);
    }
    const tools = toSpecs();
    await run(p, "plain reply", [{ role: "user", content: "Say hello in three words." }], []);
    const calls = await run(p, "tool call", [{ role: "system", content: "You are a food ordering assistant. Use tools." }, { role: "user", content: "Find biryani under 300 rupees." }], tools);
    if (calls?.length) {
      const c = calls[0];
      await run(p, "tool result round trip", [{ role: "user", content: "Find biryani under 300 rupees." }, { role: "assistant", content: null, tool_calls: [{ id: c.id, type: "function", function: { name: c.name, arguments: c.arguments }, ...(c.extra_content ? { extra_content: c.extra_content } : {}) }] }, { role: "tool", tool_call_id: c.id, name: c.name, content: JSON.stringify({ total_matches: 1, restaurants: [{ name: "Test Kitchen" }] }) }], tools);
    }
  }
  console.log("\nIf every line above says OK, the app's language model works. Otherwise send me the FAIL lines.");
})();
