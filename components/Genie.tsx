"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { api, pretty, sse } from "@/lib/client";
import { ProfileForm, type ProfileDraft } from "./ProfileForm";

interface Tool { id: string; name: string; args: any; by: string; done: boolean; isError: boolean; summary: string; data: any }
interface Msg { id: string; role: "user" | "assistant"; content: string; tools: Tool[]; preview?: any; note?: boolean }
const uid = () => Math.random().toString(36).slice(2, 10);
const STAGES = [["PLACED", "Placed"], ["ACCEPTED", "Accepted"], ["PREPARING", "Cooking"], ["OUT_FOR_DELIVERY", "On the way"], ["DELIVERED", "Delivered"]] as const;
const STAGE_NOTE: Record<string, string> = { ACCEPTED: "The restaurant accepted your order.", PREPARING: "The kitchen is cooking.", OUT_FOR_DELIVERY: "Your order is on its way.", DELIVERED: "Delivered. Enjoy your meal!", CANCELLED: "The order was cancelled." };

function dayPart(h: number) { return h < 11 ? "breakfast" : h < 16 ? "lunch" : h < 19 ? "snack" : h < 23 ? "dinner" : "late"; }
function suggestions(h: number, diet: string): string[] {
  const base: Record<string, string[]> = {
    breakfast: ["Something light for breakfast under ₹200", "South Indian breakfast, not too spicy"],
    lunch: ["A filling lunch under ₹300 in 30 minutes", "Spicy biryani, whatever's best nearby"],
    snack: ["A quick snack under ₹150", "Something sweet under ₹150"],
    dinner: ["Dinner under ₹400, nothing too heavy", "Order my usual"],
    late: ["Something quick and warm tonight", "A dessert under ₹200"],
  };
  return [...base[dayPart(h)], "Kuch spicy aur sasta chahiye"].map((s) => (diet === "nonveg" || !/biryani/.test(s) ? s : "Spicy veg biryani, best nearby"));
}
const speak = (t: string) => { try { const u = new SpeechSynthesisUtterance(t); u.lang = "en-IN"; speechSynthesis.cancel(); speechSynthesis.speak(u); } catch { /* unsupported */ } };

function ToolTrace({ tools }: { tools: Tool[] }) {
  const [open, setOpen] = useState<string | null>(null);
  if (!tools.length) return null;
  return (
    <div className="trace" aria-label="What Genie did">
      {tools.map((t) => {
        const blocked = t.isError;
        return (
          <motion.div key={t.id} layout initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }} className={`tool ${blocked ? "blocked" : ""} ${t.done ? "" : "running"}`}>
            <button onClick={() => setOpen(open === t.id ? null : t.id)} aria-expanded={open === t.id}>
              <span className="ti">{!t.done ? <i className="spin" /> : blocked ? "🛡" : "✓"}</span>
              <b>{t.name}</b>
              <span className="ts">{t.done ? (blocked ? `Blocked: ${t.summary.replace(/^[A-Z_]+:\s*/, "")}` : t.summary) : "working…"}</span>
              {t.by === "code" && <em>by system</em>}
            </button>
            <AnimatePresence initial={false}>
              {open === t.id && <motion.pre initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }}>{JSON.stringify({ args: t.args, result: t.data }, null, 1)}</motion.pre>}
            </AnimatePresence>
          </motion.div>
        );
      })}
    </div>
  );
}

function PreviewCard({ p, onYes, onEdit, disabled }: { p: any; onYes: () => void; onEdit: () => void; disabled: boolean }) {
  const c = p.cart;
  return (
    <motion.div className="preview" initial={{ opacity: 0, y: 10, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={{ type: "spring", stiffness: 300, damping: 26 }}>
      <header><b>{c.restaurant.name}</b><span>about {c.eta_minutes} min</span></header>
      <ul>{c.items.map((i: any) => <li key={i.dish_id}><span>{i.quantity} × {i.name}</span><span className="money">₹{i.line_total}</span></li>)}</ul>
      <footer><span>Total</span><b className="money">₹{c.total}</b></footer>
      <p className="addr">To: {c.delivery_address}</p>
      {p.requires_high_value_reconfirmation && <p className="warn">Above ₹2,000: I'll ask you to confirm twice.</p>}
      <div className="actions">
        <motion.button whileTap={{ scale: 0.96 }} className="primary" disabled={disabled} onClick={onYes}>Yes, place it</motion.button>
        <button className="ghost" onClick={onEdit}>Change something</button>
      </div>
    </motion.div>
  );
}

function Tracker({ order, onCancel }: { order: any; onCancel: () => void }) {
  const idx = order.status === "CANCELLED" ? 0 : STAGES.findIndex(([s]) => s === order.status);
  const pct = (idx / (STAGES.length - 1)) * 100;
  return (
    <motion.section layout className={`panel tracker ${order.status === "CANCELLED" ? "dead" : ""}`} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}>
      <h3>{order.restaurant.name}</h3>
      <p className="sub">{order.status === "DELIVERED" ? "Delivered" : order.status === "CANCELLED" ? "Cancelled" : `Arriving in about ${order.eta_remaining_minutes} min`} · ₹{order.total}</p>
      <div className="route" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
        <div className="line" /><motion.div className="line fill" animate={{ width: `${pct}%` }} transition={{ type: "spring", stiffness: 90, damping: 20 }} />
        {STAGES.map(([s, label], i) => <div key={s} className={`stop ${i <= idx && order.status !== "CANCELLED" ? "on" : ""}`} style={{ left: `${(i / 4) * 100}%` }}><i /><small>{label}</small></div>)}
        {order.status !== "CANCELLED" && <motion.div className="scooter" animate={{ left: `${pct}%` }} transition={{ type: "spring", stiffness: 90, damping: 20 }}>🛵</motion.div>}
      </div>
      {order.can_cancel && <button className="ghost danger" onClick={onCancel}>Cancel order</button>}
    </motion.section>
  );
}

export function Genie({ user, setUser, onLogout }: { user: any; setUser: (u: any) => void; onLogout: () => void }) {
  const [msgs, setMsgs] = useState<Msg[]>([{ id: "hi", role: "assistant", content: `Hi ${user.name && user.name !== "Guest" ? user.name.split(" ")[0] : "there"}. Tell me what you're craving, a budget or a time limit. I'll keep to your ${user.diet === "nonveg" ? "non-veg" : user.diet} diet${user.allergens.length ? ` and keep away from ${user.allergens.map(pretty).join(", ")}` : ""}.`, tools: [] }]);
  const [input, setInput] = useState(""), [busy, setBusy] = useState(false), [cart, setCart] = useState<any>(null), [order, setOrder] = useState<any>(null);
  const [profileOpen, setProfileOpen] = useState(false), [draft, setDraft] = useState<ProfileDraft>(user), [listening, setListening] = useState(false), [voiceOut, setVoiceOut] = useState(false);
  const endRef = useRef<HTMLDivElement>(null), inputRef = useRef<HTMLTextAreaElement>(null), lastStatus = useRef<string>("");
  const hour = useMemo(() => new Date().getHours(), []);

  const refreshCart = useCallback(() => api("/cart").then(setCart).catch(() => {}), []);
  useEffect(() => { refreshCart(); api("/orders").then((r) => { const o = r.orders.find((x: any) => !["DELIVERED", "CANCELLED"].includes(x.status)); if (o) { lastStatus.current = o.status; setOrder(o); } }).catch(() => {}); }, [refreshCart]);
  useEffect(() => { const go = () => endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" }); go(); const t = setTimeout(go, 450); return () => clearTimeout(t); }, [msgs]); // second pass: preview cards animate in after the first scroll
  useEffect(() => { const el = inputRef.current; if (el) { el.style.height = "auto"; el.style.height = `${Math.min(el.scrollHeight, 144)}px`; } }, [input]);

  // G3: live tracking pushed over SSE, and announced in the chat as it changes.
  const orderId = order?.order_id as string | undefined, live = order && !["DELIVERED", "CANCELLED"].includes(order.status);
  useEffect(() => {
    if (!orderId || !live) return;
    const ac = new AbortController();
    (async () => {
      for (let k = 0; k < 60 && !ac.signal.aborted; k++) {
        let ended = false;
        try { for await (const ev of sse(`/api/orders/${orderId}/stream`, { signal: ac.signal })) { if (ev.type === "order") setOrder(ev.order); if (ev.type === "end") ended = true; } }
        catch { if (ac.signal.aborted) return; await new Promise((r) => setTimeout(r, 1500)); }
        if (ended) return;
      }
    })();
    return () => ac.abort();
  }, [orderId, live]);
  useEffect(() => {
    if (!order || order.status === lastStatus.current) return;
    const first = !lastStatus.current; lastStatus.current = order.status;
    if (first || !STAGE_NOTE[order.status]) return;
    const text = STAGE_NOTE[order.status];
    setMsgs((m) => [...m, { id: uid(), role: "assistant", content: text, tools: [], note: true }]);
    if (voiceOut) speak(text);
  }, [order, voiceOut]);

  const send = useCallback(async (text: string) => {
    text = text.trim(); if (!text || busy) return;
    const aId = uid();
    const history = [...msgs.filter((m) => !m.note && m.id !== "hi" && m.content), { id: uid(), role: "user" as const, content: text, tools: [] }];
    setMsgs([...msgs, history[history.length - 1], { id: aId, role: "assistant", content: "", tools: [] }]);
    setInput(""); setBusy(true);
    const upd = (f: (m: Msg) => Msg) => setMsgs((all) => all.map((m) => (m.id === aId ? f(m) : m)));
    let spoken = "";
    try {
      for await (const ev of sse("/api/chat", { method: "POST", body: JSON.stringify({ messages: history.map((m) => ({ role: m.role, content: m.content })) }) })) {
        if (ev.type === "text") { spoken += ev.delta; upd((m) => ({ ...m, content: m.content + ev.delta })); }
        else if (ev.type === "tool_call") upd((m) => ({ ...m, tools: [...m.tools, { id: ev.id, name: ev.name, args: ev.args, by: ev.by, done: false, isError: false, summary: "", data: null }] }));
        else if (ev.type === "tool_result") upd((m) => ({ ...m, tools: m.tools.map((t) => (t.id === ev.id ? { ...t, done: true, isError: ev.isError, summary: ev.summary, data: ev.data } : t)) }));
        else if (ev.type === "cart") setCart(ev.cart);
        else if (ev.type === "preview") upd((m) => ({ ...m, preview: ev.preview }));
        else if (ev.type === "order") { setOrder(ev.order); refreshCart(); upd((m) => ({ ...m, preview: undefined })); }
        else if (ev.type === "error") upd((m) => ({ ...m, content: m.content + (m.content ? "\n\n" : "") + (/No LLM key/.test(ev.message) ? "Genie's language model isn't configured yet. The server needs a GEMINI_API_KEY." : /\b429\b|quota/i.test(ev.message) ? "Genie is busy right now: the free AI quota was reached. Please try again in about a minute." : `I hit a snag reaching my language model. Details: ${String(ev.message).slice(0, 220)}`) }));
      }
    } catch (e: any) { if (e.status === 401) { onLogout(); return; } upd((m) => ({ ...m, content: m.content || e.message })); }
    finally { setBusy(false); refreshCart(); if (voiceOut && spoken) speak(spoken.replace(/\s+/g, " ")); }
  }, [msgs, busy, refreshCart, voiceOut, onLogout]);

  const listen = () => {
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) { setInput("Voice input isn't supported in this browser."); return; }
    const r = new SR(); r.lang = "en-IN"; r.interimResults = false;
    r.onstart = () => setListening(true); r.onend = () => setListening(false);
    r.onresult = (e: any) => send(e.results[0][0].transcript);
    r.start();
  };
  const change = async (dish: string, qty: number | null) => {
    try { setCart(qty === null ? await api(`/cart/items/${dish}`, { method: "DELETE" }) : await api("/cart/items", { body: { dish_id: dish, quantity: qty, set_exact: true } })); } catch (e: any) { setMsgs((m) => [...m, { id: uid(), role: "assistant", content: e.message, tools: [], note: true }]); }
  };
  const saveProfile = async () => { const r = await api("/me", { method: "PUT", body: draft }); setUser(r.user); setProfileOpen(false); refreshCart(); };
  const cancel = async () => { try { setOrder(await api(`/orders/${order.order_id}/cancel`, { method: "POST" })); } catch (e: any) { setMsgs((m) => [...m, { id: uid(), role: "assistant", content: e.message, tools: [], note: true }]); } };
  const lastPreviewId = [...msgs].reverse().find((m) => m.preview)?.id;
  const spent = cart?.total ?? 0;

  return (
    <div className="shell">
      <header className="top">
        <div className="logo sm">twiggy<span>genie</span></div>
        <div className="who">
          <span className="chip static">{user.diet === "nonveg" ? "Non-veg" : user.diet}</span>
          {user.allergens.map((a: string) => <span className="chip static danger" key={a}>no {pretty(a)}</span>)}
          <span className="chip static">{user.city}</span>
        </div>
        <div className="top-actions">
          <button className={`icon ${voiceOut ? "on" : ""}`} aria-pressed={voiceOut} title="Read replies aloud" onClick={() => setVoiceOut((v) => !v)}>🔊</button>
          <button className="ghost" onClick={() => { setDraft(user); setProfileOpen(true); }}>Profile</button>
          <button className="ghost" onClick={onLogout}>Log out</button>
        </div>
      </header>

      <main className="cols">
        <section className="chat" aria-label="Chat with Genie">
          <div className="log" aria-live="polite">
            <AnimatePresence initial={false}>
              {msgs.map((m) => (
                <motion.div key={m.id} layout="position" className={`msg ${m.role} ${m.note ? "note" : ""}`} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ type: "spring", stiffness: 360, damping: 30 }}>
                  {m.role === "assistant" && !m.note && <div className="avatar">G</div>}
                  <div className="body">
                    <ToolTrace tools={m.tools} />
                    {(m.content || (busy && m.role === "assistant" && !m.tools.length && m.id === msgs[msgs.length - 1].id)) && <div className="bubble">{m.content || <span className="dots"><i /><i /><i /></span>}</div>}
                    {m.preview && m.id === lastPreviewId && !order?.status?.match(/PLACED/) && <PreviewCard p={m.preview} disabled={busy} onYes={() => send("yes")} onEdit={() => inputRef.current?.focus()} />}
                  </div>
                </motion.div>
              ))}
            </AnimatePresence>
            <div ref={endRef} />
          </div>
          <div className="suggest">
            {suggestions(hour, user.diet).map((s) => <motion.button whileHover={{ y: -2 }} whileTap={{ scale: 0.95 }} key={s} className="chip" disabled={busy} onClick={() => send(s)}>{s}</motion.button>)}
          </div>
          <form className="composer" onSubmit={(e) => { e.preventDefault(); send(input); }}>
            <textarea ref={inputRef} rows={1} value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(input); } }} placeholder="Type any dish or craving, e.g. spicy paneer under ₹300 in 30 minutes…" aria-label="Message Genie" maxLength={600} />
            <motion.button type="button" whileTap={{ scale: 0.9 }} className={`icon mic ${listening ? "on" : ""}`} onClick={listen} aria-label="Speak your order">🎙</motion.button>
            <motion.button whileTap={{ scale: 0.95 }} className="primary" disabled={busy || !input.trim()}>Send</motion.button>
          </form>
        </section>

        <aside className="rail">
          <motion.section layout className="panel cart">
            <h3>Your cart</h3>
            {cart?.restaurant && <p className="sub">{cart.restaurant.name} · about {cart.eta_minutes} min</p>}
            <AnimatePresence initial={false} mode="popLayout">
              {!cart || !cart.items.length ? <motion.p key="empty" className="empty" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>Nothing here yet. Tell Genie what you feel like eating.</motion.p>
                : cart.items.map((i: any) => (
                  <motion.div key={i.dish_id} layout initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -24, height: 0 }} className="line-item">
                    <div><b>{i.name}</b><small>{pretty(i.veg_type)} · spice {i.spice_level}/5</small></div>
                    <div className="qty">
                      <button aria-label={`Fewer ${i.name}`} onClick={() => change(i.dish_id, i.quantity - 1 <= 0 ? null : i.quantity - 1)}>−</button>
                      <AnimatePresence mode="popLayout" initial={false}><motion.span key={i.quantity} initial={{ y: -8, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 8, opacity: 0 }}>{i.quantity}</motion.span></AnimatePresence>
                      <button aria-label={`More ${i.name}`} onClick={() => change(i.dish_id, i.quantity + 1)}>+</button>
                    </div>
                    <span className="money">₹{i.line_total}</span>
                  </motion.div>))}
            </AnimatePresence>
            {cart?.items.length > 0 && (
              <motion.div layout className="totals">
                <div className="bar" title={`Budget ₹${user.budget}`}><motion.i animate={{ width: `${Math.min(100, (spent / user.budget) * 100)}%` }} className={spent > user.budget ? "over" : ""} /></div>
                <div className="trow"><span>Total</span><b className="money">₹{cart.total}</b></div>
                <small className={spent > user.budget ? "over-txt" : ""}>{spent > user.budget ? `₹${spent - user.budget} over your ₹${user.budget} budget` : `₹${user.budget - spent} left of your ₹${user.budget} budget`}</small>
                {cart.warnings.filter((w: string) => !/budget/.test(w)).map((w: string) => <small key={w} className="over-txt">{w}</small>)}
                <button className="ghost" onClick={async () => setCart(await api("/cart", { method: "DELETE" }))}>Clear cart</button>
              </motion.div>)}
          </motion.section>
          <AnimatePresence>{order && <Tracker key={order.order_id} order={order} onCancel={cancel} />}</AnimatePresence>
        </aside>
      </main>

      <AnimatePresence>
        {profileOpen && (
          <>
            <motion.div className="scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setProfileOpen(false)} />
            <motion.aside className="drawer" role="dialog" aria-label="Profile" initial={{ x: "100%" }} animate={{ x: 0 }} exit={{ x: "100%" }} transition={{ type: "spring", stiffness: 320, damping: 34 }}>
              <h2>Your profile</h2><p className="sub">Genie and the server both follow these rules on every order.</p>
              <ProfileForm value={draft} onChange={setDraft} />
              <div className="actions"><button className="primary" onClick={saveProfile}>Save profile</button><button className="ghost" onClick={() => setProfileOpen(false)}>Close</button></div>
            </motion.aside>
          </>
        )}
      </AnimatePresence>
    </div>
  );
}
