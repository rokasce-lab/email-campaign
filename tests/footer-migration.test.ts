import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { describe, expect, it } from "vitest";
import { DEFAULT_FOOTER_SNIPPET } from "@/server/templates/assemble";

const OLD_DEFAULT = '{{{ snippet "footer-retina-badges_newbb" }}}';
const migration = fs.readFileSync(
  path.join(process.cwd(), "drizzle/0006_footer_content_block.sql"),
  "utf8",
);

/** A migrated database holding one footerSnippet row, then the footer migration run over it. */
function footerAfterMigration(stored: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-footer-"));
  const sqlite = new Database(path.join(dir, "test.db"));
  migrate(drizzle(sqlite), { migrationsFolder: path.join(process.cwd(), "drizzle") });
  sqlite
    .prepare("INSERT INTO settings (key, value, version_no, updated_at) VALUES (?, ?, 3, 0)")
    .run("footerSnippet", JSON.stringify(stored));
  sqlite.exec(migration);
  const row = sqlite
    .prepare("SELECT value, version_no AS versionNo FROM settings WHERE key = 'footerSnippet'")
    .get() as { value: string; versionNo: number };
  sqlite.close();
  return { value: JSON.parse(row.value) as string, versionNo: row.versionNo };
}

describe("footerSnippet migration", () => {
  it("moves a stored old default to the new default and bumps the version", () => {
    const row = footerAfterMigration(OLD_DEFAULT);
    expect(row.value).toBe(DEFAULT_FOOTER_SNIPPET);
    expect(row.versionNo).toBe(4);
  });

  it("leaves a custom footer untouched", () => {
    const custom = '{{{ snippet "our-own-footer" }}}';
    const row = footerAfterMigration(custom);
    expect(row.value).toBe(custom);
    expect(row.versionNo).toBe(3);
  });

  it("is a no-op the second time", () => {
    const once = footerAfterMigration(OLD_DEFAULT);
    expect(once.value).toBe(DEFAULT_FOOTER_SNIPPET);
    const again = footerAfterMigration(DEFAULT_FOOTER_SNIPPET);
    expect(again).toEqual({ value: DEFAULT_FOOTER_SNIPPET, versionNo: 3 });
  });
});
