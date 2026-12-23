"use client";
import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { api } from "@/lib/client";
import { ProfileForm, type ProfileDraft } from "./ProfileForm";

const DEMO = [
  { who: "you", text: "Something spicy under ₹300, here in 30 minutes. No peanuts, I'm veg." },
  { who: "tool", text: "search_restaurants  →  4 matches, all peanut-free and veg" },
  { who: "tool", text: "add_to_cart  →  Paneer Tikka Masala, ₹249" },
  { who: "genie", text: "Added from Tandoor Tales: ₹249, about 24 min. Shall I place it?" },
  { who: "tool", text: "add_to_cart  →  Prawn Curry  blocked: shellfish, not veg", bad: true },
];
function Demo() {
  const [n, setN] = useState(0);
  useEffect(() => { const t = setInterval(() => setN((x) => (x >= DEMO.length + 2 ? 0 : x + 1)), 1700); return () => clearInterval(t); }, []);
  return (
    <div className="demo" aria-hidden>
      <AnimatePresence initial={false}>
        {DEMO.slice(0, n).map((m, i) => (
          <motion.div key={i} layout initial={{ opacity: 0, y: 14, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0 }} transition={{ type: "spring", stiffness: 380, damping: 30 }}
            className={`dm ${m.who} ${(m as any).bad ? "bad" : ""}`}>{m.who === "tool" ? (m as any).bad ? "🛡 " : "⚙ " : ""}{m.text}</motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}

export function Auth({ onAuthed }: { onAuthed: (u: any, token: string) => void }) {
  const [mode, setMode] = useState<"signup" | "login">("signup");
  const [email, setEmail] = useState(""), [password, setPassword] = useState(""), [name, setName] = useState("");
  const [profile, setProfile] = useState<ProfileDraft>({ diet: "veg", allergens: [], city: "Bengaluru", address: "Central Bengaluru", budget: 500 });
  const [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr("");
    try {
      const r = mode === "signup" ? await api("/auth/signup", { body: { email, password, name, ...profile } }) : await api("/auth/login", { body: { email, password } });
      onAuthed(r.user, r.token);
    } catch (x: any) { setErr(x.message); } finally { setBusy(false); }
  };
  return (
    <main className="auth">
      <section className="hero">
        <div className="logo">twiggy<span>genie</span></div>
        <h1>Say what you want to eat. Genie handles the rest, safely.</h1>
        <p>Diet and allergen rules are enforced by the server, not by a prompt, so a slip from the AI can't put peanuts in your cart.</p>
        <Demo />
      </section>
      <section className="card-form">
        <div className="tabs">
          {(["signup", "login"] as const).map((m) => (
            <button key={m} className={mode === m ? "on" : ""} onClick={() => { setMode(m); setErr(""); }}>
              {mode === m && <motion.span layoutId="tab" className="tab-pill" />}<span>{m === "signup" ? "Create account" : "Log in"}</span>
            </button>
          ))}
        </div>
        <form onSubmit={submit}>
          <AnimatePresence initial={false} mode="popLayout">
            {mode === "signup" && <motion.label key="n" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }}>Name<input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" /></motion.label>}
          </AnimatePresence>
          <label>Email<input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" /></label>
          <label>Password<input type="password" required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={mode === "signup" ? "new-password" : "current-password"} /></label>
          <AnimatePresence initial={false}>
            {mode === "signup" && <motion.div key="p" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} style={{ overflow: "hidden" }}><ProfileForm value={profile} onChange={setProfile} /></motion.div>}
          </AnimatePresence>
          <AnimatePresence>{err && <motion.p className="err" role="alert" initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: [0, -6, 6, 0] }} exit={{ opacity: 0 }}>{err}</motion.p>}</AnimatePresence>
          <motion.button whileTap={{ scale: 0.97 }} className="primary" disabled={busy}>{busy ? "One moment" : mode === "signup" ? "Start ordering" : "Log in"}</motion.button>
        </form>
      </section>
    </main>
  );
}
