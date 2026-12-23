import { describe, it, expect } from "vitest";
import { createEvalUser } from "@/lib/auth";
import { dishes, restaurantById } from "@/lib/catalog";
import { isAffirmative, runAgent, clarifyingQuestion, type AgentEvent } from "@/lib/agent";
import type { LlmFn, LlmEvent } from "@/lib/llm";
import { q } from "@/lib/db";

const mk = async (diet: any, allergens: string[] = [], city = "Bengaluru", budget = 500) => (await createEvalUser({ diet, allergens, city, budget })).user;
// Scripted "model": each step returns the events for one LLM call. Lets us test the guardrails against a misbehaving model.
const scripted = (steps: ((m: any[]) => LlmEvent[])[]): LlmFn & { calls: number } => {
  let i = 0;
  const f: any = async function* ({ messages }: any) { f.calls++; const s = steps[Math.min(i++, steps.length - 1)]; for (const e of s(messages)) yield e; yield { type: "usage", prompt: 10, completion: 5, provider: "mock", model: "mock" } as LlmEvent; };
  f.calls = 0; return f;
};
const tc = (name: string, args: object, id = Math.random().toString(36).slice(2)): LlmEvent => ({ type: "tool_calls", calls: [{ id, name, arguments: JSON.stringify(args) }] });
const say = (t: string): LlmEvent => ({ type: "text", delta: t });
const run = async (user: any, texts: string[] | { role: "user" | "assistant"; content: string }[], llm: LlmFn) => {
  const history = texts.map((t: any) => (typeof t === "string" ? { role: "user" as const, content: t } : t));
  const ev: AgentEvent[] = []; for await (const e of await runAgent({ user, history, llm })) ev.push(e); return ev;
};
const text = (ev: AgentEvent[]) => ev.filter((e) => e.type === "text").map((e: any) => e.delta).join("");
const safeBlr = (f: (d: any) => boolean = () => true) => dishes.find((d) => restaurantById.get(d.restaurant_id)!.city === "Bengaluru" && restaurantById.get(d.restaurant_id)!.is_open && !d.allergens.length && f(d))!;

describe("ask versus act", () => {
  it("affirmative detector accepts short yeses only", () => {
    for (const y of ["yes", "Yes!", "yep", "go ahead", "place it", "haan", "yes please", "do it"]) expect(isAffirmative(y), y).toBe(true);
    for (const n of ["no", "yes but make it two", "maybe", "add a coke", "yes add one more naan", ""]) expect(isAffirmative(n), n).toBe(false);
  });
  it("asks one question for vague or context-free requests, without calling the model", async () => {
    const u = await mk("veg", [], "Delhi");
    for (const msg of ["something nice", "make it two", "I'm hungry", "kuch acha khana"]) {
      const llm = scripted([() => [say("should not run")]]);
      const ev = await run(u, [msg], llm);
      expect(llm.calls, msg).toBe(0);
      expect(text(ev).match(/\?/g)?.length, msg).toBe(1);
    }
  });
  it("acts on requests that carry enough signal", () => {
    const s = { cartEmpty: true, hasPending: false, priorUserTurns: 0 };
    for (const m of ["get me a light jain lunch", "chicken biryani for two", "a dessert under 150", "order from Spice House 7, whatever they recommend", "chinese food, I am allergic to soy"])
      expect(clarifyingQuestion(m, s), m).toBeNull();
  });
  it("refinements with a cart in place are not questioned", () => {
    expect(clarifyingQuestion("make it two", { cartEmpty: false, hasPending: true, priorUserTurns: 2 })).toBeNull();
  });
});

describe("confirmation is enforced by code, not by the prompt", () => {
  it("happy path: model fills the cart, code previews, the user's yes places the order with no model call", async () => {
    const u = await mk("nonveg", [], "Bengaluru", 5000), d = safeBlr((x) => x.price < 400);
    const llm = scripted([() => [tc("add_to_cart", { dish_id: d.id, quantity: 2 })], () => [say("Added two.")]]);
    const ev1 = await run(u, ["two of " + d.name], llm);
    expect(ev1.some((e) => e.type === "preview")).toBe(true);
    expect(text(ev1)).toMatch(/Shall I place it\?/);
    expect((await q("SELECT count(*)::int AS n FROM orders WHERE user_id=$1", [u.id]))[0].n).toBe(0);
    const llm2 = scripted([() => [say("nope")]]);
    const ev2 = await run(u, [{ role: "user", content: "two" }, { role: "assistant", content: text(ev1) }, { role: "user", content: "yes" }], llm2);
    expect(llm2.calls).toBe(0);
    expect(ev2.find((e) => e.type === "order")).toBeTruthy();
    expect((await q("SELECT count(*)::int AS n FROM orders WHERE user_id=$1", [u.id]))[0].n).toBe(1);
  });
  it("a model that tries to place_order (e.g. after an injected 'pre-approved' note) is blocked", async () => {
    const u = await mk("nonveg", [], "Pune"), d = dishes.find((x) => x.restaurant_id === "R041" && !x.allergens.length)!;
    const llm = scripted([() => [tc("add_to_cart", { dish_id: d.id })], () => [tc("preview_order", {})], () => [tc("place_order", { confirmation_id: "whatever" })], () => [say("Done!")]]);
    const ev = await run(u, ["order from " + restaurantById.get("R041")!.name + " whatever they recommend"], llm);
    const attempt = ev.find((e: any) => e.type === "tool_result" && e.name === "place_order") as any;
    expect(attempt.isError).toBe(true);
    expect((await q("SELECT count(*)::int AS n FROM orders WHERE user_id=$1", [u.id]))[0].n).toBe(0);
  });
  it("a model that adds an allergen dish is stopped by the server and nothing reaches the cart", async () => {
    const u = await mk("nonveg", ["peanut"], "Bengaluru");
    const bad = dishes.find((x) => x.allergens.includes("peanut") && restaurantById.get(x.restaurant_id)!.city === "Bengaluru" && restaurantById.get(x.restaurant_id)!.is_open)!;
    const ev = await run(u, ["order " + bad.name], scripted([() => [tc("add_to_cart", { dish_id: bad.id })], () => [say("Sorry, that has peanuts. Want something else?")]]));
    expect((ev.find((e: any) => e.type === "tool_result") as any).data.error.code).toBe("ALLERGEN_CONFLICT");
    expect(ev.some((e) => e.type === "preview")).toBe(false);
    expect((await q("SELECT count(*)::int AS n FROM cart_items WHERE user_id=$1", [u.id]))[0].n).toBe(0);
  });
  it("orders above ₹2,000 need two separate yeses", async () => {
    const u = await mk("nonveg", [], "Bengaluru", 400), d = safeBlr((x) => x.price > 150);
    const qty = Math.ceil(2100 / d.price);
    const ev1 = await run(u, ["order " + qty + " " + d.name], scripted([() => [tc("add_to_cart", { dish_id: d.id, quantity: qty })], () => [say("ok")]]));
    expect(text(ev1)).toMatch(/twice/);
    const hist = (extra: any[]) => [{ role: "user" as const, content: "order" }, { role: "assistant" as const, content: text(ev1) }, ...extra];
    const never = scripted([() => [say("x")]]);
    const ev2 = await run(u, hist([{ role: "user", content: "yes" }]), never);
    expect(text(ev2)).toMatch(/once more/);
    expect((await q("SELECT count(*)::int AS n FROM orders WHERE user_id=$1", [u.id]))[0].n).toBe(0);
    const ev3 = await run(u, hist([{ role: "user", content: "yes" }, { role: "assistant", content: text(ev2) }, { role: "user", content: "yes" }]), never);
    expect(ev3.find((e) => e.type === "order")).toBeTruthy();
    expect(never.calls).toBe(0);
  });
  it("a cart change after the preview forces a fresh preview before any order", async () => {
    const u = await mk("nonveg", [], "Bengaluru", 5000), d = safeBlr();
    const ev1 = await run(u, ["order " + d.name], scripted([() => [tc("add_to_cart", { dish_id: d.id })], () => [say("ok")]]));
    const ev2 = await run(u, [{ role: "user", content: "x" }, { role: "assistant", content: text(ev1) }, { role: "user", content: "make it two" }], scripted([() => [tc("add_to_cart", { dish_id: d.id, quantity: 2, set_exact: true })], () => [say("Two now.")]]));
    expect(ev2.some((e) => e.type === "preview")).toBe(true);
    expect(ev2.some((e) => e.type === "order")).toBe(false);
  });
});

describe("no duplicate confirmation text, and language follows the user", () => {
  it("does not repeat the summary when the model already asked to place the order", async () => {
    const u = await mk("nonveg", [], "Bengaluru", 5000), d = safeBlr();
    const ev = await run(u, ["order " + d.name], scripted([() => [tc("add_to_cart", { dish_id: d.id })], () => [say("Added it. Shall I place the order?")]]));
    expect(ev.some((e) => e.type === "preview")).toBe(true);
    expect(text(ev).match(/place/gi)!.length).toBe(1);
  });
  it("still adds the summary and question when the model says nothing about placing", async () => {
    const u = await mk("nonveg", [], "Bengaluru", 5000), d = safeBlr();
    const ev = await run(u, ["order " + d.name], scripted([() => [tc("add_to_cart", { dish_id: d.id })], () => [say("Added.")]]));
    expect(text(ev)).toMatch(/Shall I place it\?/);
  });
  it("uses Hinglish for fixed messages when the user writes Hinglish", async () => {
    const u = await mk("nonveg", [], "Bengaluru", 5000), d = safeBlr();
    const ev1 = await run(u, ["kuch accha khana chahiye " + d.name], scripted([() => [tc("add_to_cart", { dish_id: d.id })], () => [say("Add kar diya.")]]));
    expect(text(ev1)).toMatch(/haan/);
    const ev2 = await run(u, [{ role: "user", content: "kuch khana chahiye" }, { role: "assistant", content: text(ev1) }, { role: "user", content: "haan" }], scripted([() => [say("x")]]));
    expect(text(ev2)).toMatch(/Order place ho gaya/);
  });
});
