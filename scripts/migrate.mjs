// Standalone migrator for the container entrypoint — no tsx in the runtime image.
import path from "node:path";
import fs from "node:fs";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";

const dataDir = process.env.DATA_DIR ?? "/data";
const dbPath = process.env.DATABASE_PATH ?? path.join(dataDir, "app.db");
fs.mkdirSync(path.dirname(dbPath), { recursive: true });

const sqlite = new Database(dbPath);
sqlite.pragma("busy_timeout = 5000");
sqlite.pragma("journal_mode = WAL");
sqlite.pragma("foreign_keys = ON");

migrate(drizzle(sqlite), { migrationsFolder: path.join(process.cwd(), "drizzle") });
console.log(`[migrate] schema up to date at ${dbPath}`);
sqlite.close();
