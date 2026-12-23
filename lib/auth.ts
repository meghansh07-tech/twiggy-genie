import { randomBytes, scryptSync, timingSafeEqual, createHash, randomUUID } from "node:crypto";
import { q } from "./db";
import { now } from "./clock";
import { CITIES } from "./catalog";
import { DIETS, normalizeAllergens, type Diet } from "./safety";

export interface User {
  id: string; email: string; name: string; diet: Diet; allergens: string[]; city: string; address: string;
  lat: number; lng: number; budget: number;
}
export class HttpError extends Error { constructor(public status: number, message: string) { super(message); } }

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
function hashPassword(pw: string) { const salt = randomBytes(16); return `${salt.toString("hex")}:${scryptSync(pw, salt, 32).toString("hex")}`; }
function verifyPassword(pw: string, stored: string) {
  const [salt, hash] = stored.split(":");
  const test = scryptSync(pw, Buffer.from(salt, "hex"), 32);
  return timingSafeEqual(test, Buffer.from(hash, "hex"));
}
export function rowToUser(r: any): User {
  const allergens = typeof r.allergens === "string" ? JSON.parse(r.allergens) : r.allergens;
  return { id: r.id, email: r.email, name: r.name, diet: r.diet, allergens, city: r.city, address: r.address, lat: r.lat, lng: r.lng, budget: r.budget };
}
function matchCity(c: unknown): string {
  const hit = Object.keys(CITIES).find((k) => k.toLowerCase() === String(c ?? "").trim().toLowerCase());
  if (!hit) throw new HttpError(400, `city must be one of: ${Object.keys(CITIES).join(", ")}`);
  return hit;
}
export interface ProfileInput { diet?: unknown; allergens?: unknown; city?: unknown; address?: unknown; budget?: unknown; name?: unknown }
function cleanProfile(p: ProfileInput, base?: User) {
  const diet = (p.diet ?? base?.diet ?? "nonveg") as Diet;
  if (!DIETS.includes(diet)) throw new HttpError(400, `diet must be one of: ${DIETS.join(", ")}`);
  const city = matchCity(p.city ?? base?.city ?? "Bengaluru");
  const budgetRaw = p.budget ?? base?.budget ?? 500;
  const budget = Number(budgetRaw);
  if (!Number.isFinite(budget) || budget <= 0 || budget > 100000) throw new HttpError(400, "budget must be a positive number");
  const allergens = p.allergens === undefined ? base?.allergens ?? [] : normalizeAllergens(p.allergens);
  const address = String(p.address ?? (base && base.city === city ? base.address : `Central ${city}`)).slice(0, 200);
  const cityChanged = base && base.city !== city;
  const lat = cityChanged || !base ? CITIES[city].lat : base.lat;
  const lng = cityChanged || !base ? CITIES[city].lng : base.lng;
  return { diet, city, budget: Math.round(budget), allergens, address, lat, lng, name: String(p.name ?? base?.name ?? "Guest").slice(0, 80) };
}

export async function issueToken(userId: string, kind: "session" | "eval"): Promise<string> {
  const token = `tg_${randomBytes(24).toString("hex")}`;
  await q("INSERT INTO tokens (hash, user_id, kind, created_at) VALUES ($1,$2,$3,$4)", [sha(token), userId, kind, now()]);
  return token;
}
async function insertUser(email: string, name: string, pass: string | null, p: ReturnType<typeof cleanProfile>): Promise<User> {
  const id = `u_${randomUUID()}`;
  await q(
    "INSERT INTO users (id,email,name,pass_hash,diet,allergens,city,address,lat,lng,budget,created_at) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11,$12)",
    [id, email, name, pass, p.diet, JSON.stringify(p.allergens), p.city, p.address, p.lat, p.lng, p.budget, now()],
  );
  return { id, email, name, diet: p.diet, allergens: p.allergens, city: p.city, address: p.address, lat: p.lat, lng: p.lng, budget: p.budget };
}
export async function signUp(email: string, password: string, profile: ProfileInput) {
  email = String(email ?? "").trim().toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(email)) throw new HttpError(400, "Enter a valid email address.");
  if (String(password ?? "").length < 8) throw new HttpError(400, "Password needs at least 8 characters.");
  if ((await q("SELECT 1 FROM users WHERE email=$1", [email])).length) throw new HttpError(409, "That email is already registered. Log in instead.");
  const user = await insertUser(email, cleanProfile(profile).name, hashPassword(password), cleanProfile(profile));
  return { user, token: await issueToken(user.id, "session") };
}
export async function logIn(email: string, password: string) {
  const rows = await q("SELECT * FROM users WHERE email=$1", [String(email ?? "").trim().toLowerCase()]);
  const r = rows[0];
  if (!r || !r.pass_hash || !verifyPassword(String(password ?? ""), r.pass_hash)) throw new HttpError(401, "Email or password is incorrect.");
  const user = rowToUser(r);
  return { user, token: await issueToken(user.id, "session") };
}
/** Contract endpoint for Twiggy's automated tests: fresh user per call, token works as the MCP bearer token. */
export async function createEvalUser(profile: ProfileInput) {
  const p = cleanProfile(profile);
  const user = await insertUser(`eval-${randomUUID()}@eval.twiggy.local`, "Eval user", null, p);
  return { user, token: await issueToken(user.id, "eval") };
}
export async function authenticate(token: string | null | undefined): Promise<User | null> {
  if (!token) return null;
  const rows = await q("SELECT u.* FROM tokens t JOIN users u ON u.id=t.user_id WHERE t.hash=$1", [sha(token)]);
  return rows[0] ? rowToUser(rows[0]) : null;
}
export function bearer(req: Request): string | null {
  const h = req.headers.get("authorization") ?? "";
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? m[1].trim() : null;
}
export async function updateProfile(user: User, patch: ProfileInput): Promise<User> {
  const p = cleanProfile(patch, user);
  await q("UPDATE users SET name=$2,diet=$3,allergens=$4::jsonb,city=$5,address=$6,lat=$7,lng=$8,budget=$9 WHERE id=$1",
    [user.id, p.name, p.diet, JSON.stringify(p.allergens), p.city, p.address, p.lat, p.lng, p.budget]);
  return { ...user, ...p };
}
