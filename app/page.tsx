"use client";
import { useEffect, useState } from "react";
import { MotionConfig, AnimatePresence, motion } from "motion/react";
import { api, getToken, setToken } from "@/lib/client";
import { Auth } from "@/components/Auth";
import { Genie } from "@/components/Genie";

export default function Home() {
  const [user, setUser] = useState<any>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!getToken()) { setReady(true); return; }
    api("/me").then((r) => setUser(r.user)).catch(() => setToken(null)).finally(() => setReady(true));
  }, []);
  const logout = () => { setToken(null); setUser(null); };
  return (
    <MotionConfig reducedMotion="user">
      <AnimatePresence mode="wait">
        {!ready ? <motion.div key="l" className="boot" exit={{ opacity: 0 }}><span className="boot-dot" />Warming up the kitchen</motion.div>
          : user ? <motion.div key="app" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}><Genie user={user} setUser={setUser} onLogout={logout} /></motion.div>
          : <motion.div key="auth" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, y: -12 }}><Auth onAuthed={(u, t) => { setToken(t); setUser(u); }} /></motion.div>}
      </AnimatePresence>
    </MotionConfig>
  );
}
