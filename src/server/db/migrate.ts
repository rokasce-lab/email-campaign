/**
 * Runs at container start, before the server binds (see entrypoint.sh).
 * With a single replica there are no concurrent-migration races.
 */
import path from "node:path";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { db, DB_PATH } from "./index";

const folder = path.join(process.cwd(), "drizzle");
migrate(db, { migrationsFolder: folder });
console.log(`[migrate] schema up to date at ${DB_PATH}`);
