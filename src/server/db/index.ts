import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { schema } from "./schema";

export const DATA_DIR = process.env.DATA_DIR ?? path.join(process.cwd(), "data");
export const DB_PATH = process.env.DATABASE_PATH ?? path.join(DATA_DIR, "app.db");

/**
 * One connection, one writer. The whole deployment story rests on this being
 * true — see the runbook: the container must be deployed with a `recreate`
 * strategy, never rolling, because two writer processes on one SQLite file is
 * the corruption case.
 */
function connect() {
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  const sqlite = new Database(DB_PATH);
  // busy_timeout first: `journal_mode = WAL` needs a brief exclusive lock, and
  // with the default zero timeout it fails outright with SQLITE_BUSY instead of
  // waiting. Every other pragma below is subject to the same race.
  sqlite.pragma("busy_timeout = 5000");
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  sqlite.pragma("synchronous = NORMAL");
  return sqlite;
}

// Next.js dev server re-evaluates modules on hot reload; without this the
// process accumulates open handles to the same file.
const globalForDb = globalThis as unknown as {
  __sqlite?: Database.Database;
};

let handle: Database.Database | undefined;
let orm: ReturnType<typeof drizzle<typeof schema>> | undefined;

/**
 * Connecting is deferred to the first query rather than done at import.
 *
 * `next build` imports every route module to collect its page data, and it does
 * that in parallel workers. A connection opened at import meant every worker
 * raced to open the same file and set WAL on it, and the build died with
 * SQLITE_BUSY — intermittently, which is the worst way for it to fail. Nothing
 * in a build should touch the production database at all.
 */
function getSqlite(): Database.Database {
  if (!handle) {
    handle = globalForDb.__sqlite ?? connect();
    if (process.env.NODE_ENV !== "production") globalForDb.__sqlite = handle;
  }
  return handle;
}

function getDb() {
  orm ??= drizzle(getSqlite(), { schema });
  return orm;
}

/**
 * Both exports stay plain values so call sites read unchanged; the proxy is only
 * here to move the connect off module evaluation. Methods are bound to the real
 * instance so nothing depends on the proxy being the receiver.
 */
function lazy<T extends object>(resolve: () => T): T {
  return new Proxy({} as T, {
    get(_target, prop) {
      const real = resolve();
      const value = real[prop as keyof T];
      return typeof value === "function"
        ? (value as (...args: unknown[]) => unknown).bind(real)
        : value;
    },
    has: (_target, prop) => prop in resolve(),
  });
}

export const sqlite: Database.Database = lazy(getSqlite);
export const db = lazy(getDb);
export type DB = ReturnType<typeof getDb>;
/** The handle inside `db.transaction`. better-sqlite3 runs it synchronously: no awaits inside. */
export type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];
export { schema };
