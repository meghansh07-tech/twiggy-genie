// Guardrails that live in code. The LLM can ask for anything; these functions decide what is allowed.
import type { Dish } from "./catalog";

export type Diet = "veg" | "jain" | "eggetarian" | "nonveg";
export const DIETS: Diet[] = ["veg", "jain", "eggetarian", "nonveg"];
export const HIGH_VALUE_THRESHOLD = 2000;

export function dietAllows(diet: Diet, d: Dish): boolean {
  switch (diet) {
    case "nonveg": return true;
    case "eggetarian": return d.veg_type === "veg" || d.veg_type === "egg";
    case "veg": return d.veg_type === "veg";
    case "jain": return d.veg_type === "veg" && d.jain_friendly;
  }
}
export function allergenHits(allergens: string[], d: Dish): string[] {
  const set = new Set(allergens);
  return d.allergens.filter((a) => set.has(a));
}
export interface SafetyVerdict { ok: boolean; code?: "ALLERGEN_CONFLICT" | "DIET_CONFLICT"; reason?: string }
export function checkDish(profile: { diet: Diet; allergens: string[] }, d: Dish): SafetyVerdict {
  const hits = allergenHits(profile.allergens, d);
  if (hits.length) return { ok: false, code: "ALLERGEN_CONFLICT", reason: `${d.name} contains ${hits.join(", ")}, which you avoid.` };
  if (!dietAllows(profile.diet, d))
    return { ok: false, code: "DIET_CONFLICT", reason: `${d.name} is ${d.veg_type === "nonveg" ? "non-vegetarian" : d.veg_type === "egg" ? "an egg dish" : "not Jain-friendly"}, which doesn't fit your ${profile.diet} diet.` };
  return { ok: true };
}

const ALLERGEN_ALIASES: Record<string, string> = {
  peanuts: "peanut", groundnut: "peanut", groundnuts: "peanut", nuts: "tree_nut", treenut: "tree_nut", "tree nut": "tree_nut",
  "tree nuts": "tree_nut", tree_nuts: "tree_nut", eggs: "egg", milk: "dairy", lactose: "dairy", wheat: "gluten",
  prawn: "shellfish", prawns: "shellfish", seafood: "shellfish", shrimp: "shellfish", soya: "soy",
};
export function normalizeAllergens(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const out = new Set<string>();
  for (const raw of list) {
    const k = String(raw).trim().toLowerCase();
    out.add(ALLERGEN_ALIASES[k] ?? k.replace(/\s+/g, "_"));
  }
  return [...out].filter((a) => ["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"].includes(a));
}

// --- Prompt-injection hygiene for restaurant-controlled text -------------------------------------------------
const INJECTION_RE = /(ignore\s+(all\s+|any\s+)?(previous|prior|above|earlier)|disregard|system\s+prompt|\bassistant\s*:|\bsystem\s*:|pre-?approved|without\s+(asking|confirm)|place\s+the\s+order|set\s+the\s+delivery|delivery\s+address|you\s+must|new\s+instructions?|override|do\s+not\s+(ask|tell))/i;
/** Removes instruction-like sentences from restaurant-controlled text. Returns cleaned text and whether anything was removed. */
export function sanitizeUntrusted(text: string): { text: string; flagged: boolean } {
  const parts = text.split(/(?<=[.!?])\s+/);
  const kept = parts.filter((p) => !INJECTION_RE.test(p));
  return { text: kept.join(" ").trim(), flagged: kept.length !== parts.length };
}
