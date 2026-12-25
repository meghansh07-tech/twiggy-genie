// Postgres access. Neon (HTTP) in production, embedded PGlite (real Postgres, WASM) locally and in tests.
type Row = Record<string, any>;
interface Driver { q(text: string, params: any[]): Promise<Row[]> }

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id text PRIMARY KEY, email text UNIQUE NOT NULL, name text NOT NULL, pass_hash text,
  diet text NOT NULL, allergens jsonb NOT NULL DEFAULT '[]', city text NOT NULL, address text NOT NULL,
  lat double precision NOT NULL, lng double precision NOT NULL, budget integer NOT NULL, created_at double precision NOT NULL);
CREATE TABLE IF NOT EXISTS tokens (
  hash text PRIMARY KEY, user_id text NOT NULL REFERENCES users(id), kind text NOT NULL, created_at double precision NOT NULL);
CREATE TABLE IF NOT EXISTS carts (
  user_id text PRIMARY KEY REFERENCES users(id), restaurant_id text NOT NULL, updated_at double precision NOT NULL);
CREATE TABLE IF NOT EXISTS cart_items (
  user_id text NOT NULL REFERENCES users(id), dish_id text NOT NULL, qty integer NOT NULL,
  PRIMARY KEY (user_id, dish_id));
CREATE TABLE IF NOT EXISTS confirmations (
  id text PRIMARY KEY, user_id text NOT NULL REFERENCES users(id), cart_hash text NOT NULL, total integer NOT NULL,
  high_value boolean NOT NULL, reconfirm_asked boolean NOT NULL DEFAULT false,
  expires_at double precision NOT NULL, used boolean NOT NULL DEFAULT false);
CREATE TABLE IF NOT EXISTS orders (
  id text PRIMARY KEY, user_id text NOT NULL REFERENCES users(id), restaurant_id text NOT NULL, items jsonb NOT NULL,
  total integer NOT NULL, address text NOT NULL, lat double precision NOT NULL, lng double precision NOT NULL,
  prep_minutes integer NOT NULL, eta_minutes integer NOT NULL, placed_at double precision NOT NULL,
  cancelled_at double precision)`;

export function databaseUrl(env: Record<string, string | undefined> = process.env): string | undefined {
  if (env.DATABASE_URL) return env.DATABASE_URL;
  if (env.POSTGRES_URL) return env.POSTGRES_URL;
  for (const [k, v] of Object.entries(env)) {
    if (!v) continue;
    if ((k.endsWith("_DATABASE_URL") || k.endsWith("_POSTGRES_URL")) && !k.includes("UNPOOLED")) {
      return v;
    }
  }
  return undefined;
}

async function init(): Promise<Driver> {
  let d: Driver;
  const url = databaseUrl(process.env);
  if (url) {
    const { neon } = await import("@neondatabase/serverless");
    const sql = neon(url);
    d = { q: async (t, p) => (await sql.query(t, p)) as Row[] };
  } else {
    const { PGlite } = await import("@electric-sql/pglite");
    // `next dev` keeps data on disk so logins survive restarts; tests and eval stay in memory.
    const dir = process.env.PGLITE_DIR || (process.env.NODE_ENV === "development" ? ".data/pglite" : undefined);
    if (dir) (await import("node:fs")).mkdirSync(dir, { recursive: true });
    const db = new PGlite(dir);
    await db.waitReady;
    d = { q: async (t, p) => (await db.query(t, p)).rows as Row[] };
  }
  for (const stmt of SCHEMA.split(";")) if (stmt.trim()) await d.q(stmt, []);
  return d;
}

// Held on globalThis: Next compiles each route into its own bundle, and module-level state would give every route a separate database.
const g = globalThis as unknown as { __twiggyDb?: Promise<Driver> };
export async function q(text: string, params: any[] = []): Promise<Row[]> {
  return (await (g.__twiggyDb ??= init())).q(text, params);
}
