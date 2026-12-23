"use client";
import { motion } from "motion/react";
import { ALLERGEN_LIST, CITY_LIST, DIET_LIST, pretty } from "@/lib/client";

export interface ProfileDraft { diet: string; allergens: string[]; city: string; address: string; budget: number }
export function ProfileForm({ value, onChange }: { value: ProfileDraft; onChange: (v: ProfileDraft) => void }) {
  const set = (p: Partial<ProfileDraft>) => onChange({ ...value, ...p });
  return (
    <div className="pf">
      <fieldset>
        <legend>What do you eat?</legend>
        <div className="seg" role="radiogroup">
          {DIET_LIST.map((d) => (
            <button type="button" key={d.id} role="radio" aria-checked={value.diet === d.id} className={value.diet === d.id ? "on" : ""} onClick={() => set({ diet: d.id })}>
              {value.diet === d.id && <motion.span layoutId="diet-pill" className="seg-pill" transition={{ type: "spring", stiffness: 500, damping: 38 }} />}
              <b>{d.label}</b><small>{d.hint}</small>
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend>Allergies Genie must never order around</legend>
        <div className="chips">
          {ALLERGEN_LIST.map((a) => {
            const on = value.allergens.includes(a);
            return <motion.button whileTap={{ scale: 0.92 }} type="button" key={a} aria-pressed={on} className={`chip ${on ? "on danger" : ""}`} onClick={() => set({ allergens: on ? value.allergens.filter((x) => x !== a) : [...value.allergens, a] })}>{on ? "✕ " : "+ "}{pretty(a)}</motion.button>;
          })}
        </div>
      </fieldset>
      <div className="row2">
        <label>City<select value={value.city} onChange={(e) => set({ city: e.target.value, address: `Central ${e.target.value}` })}>{CITY_LIST.map((c) => <option key={c}>{c}</option>)}</select></label>
        <label>Delivery address<input value={value.address} onChange={(e) => set({ address: e.target.value })} maxLength={120} /></label>
      </div>
      <label>Usual budget per order: <b className="money">₹{value.budget}</b>
        <input type="range" min={100} max={2000} step={50} value={value.budget} onChange={(e) => set({ budget: Number(e.target.value) })} />
      </label>
    </div>
  );
}
