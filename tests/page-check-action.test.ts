import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { beforeAll, expect, it, vi } from "vitest";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-page-check-"));
process.env.DATA_DIR = dir;
process.env.DATABASE_PATH = path.join(dir, "test.db");
process.env.CONFLUENCE_BASE_URL = "https://team.atlassian.net";
process.env.CONFLUENCE_EMAIL = "bot@example.com";
process.env.CONFLUENCE_API_TOKEN = "token";
process.env.CONFLUENCE_ROOT_PAGE = "100";

const cookieJar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined),
    set: (name: string, value: string) => cookieJar.set(name, value),
    delete: (name: string) => cookieJar.delete(name),
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const PAGES: Record<string, { title: string; version: number; parent: string | null }> = {
  "100": { title: "RT Comms AI", version: 1, parent: null },
  "200": { title: "Knowledge base (VPN)", version: 1, parent: "100" },
  "900": { title: "Salaries", version: 1, parent: null },
};
let reads = 0;
let m: { check: typeof import("@/server/actions/page-check"); rules: typeof import("@/server/actions/rules"); as: (role: "retention" | "designer") => Promise<void> };

beforeAll(async () => {
  vi.stubGlobal("fetch", async (url: string) => {
    const route = url.replace("https://team.atlassian.net/wiki/api/v2/", "");
    const parent = route.match(/^pages\/(\d+)\/children/)?.[1];
    if (parent) return Response.json({ results: Object.entries(PAGES).filter(([, p]) => p.parent === parent).map(([id]) => ({ id })) });
    const id = route.match(/^pages\/(\d+)/)![1];
    const p = PAGES[id];
    return Response.json({ id, title: p.title, version: { number: p.version }, parentId: p.parent, parentType: p.parent ? "page" : null, body: { storage: { value: "<h2>Validation</h2>" } } });
  });
  const { db } = await import("@/server/db");
  const schema = await import("@/server/db/schema");
  const { migrate } = await import("drizzle-orm/better-sqlite3/migrator");
  migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  await db.insert(schema.workstreams).values({ name: "NordVPN", slug: "nordvpn" });
  (await import("@/server/rules/extract")).__setRulesExtractorForTests(async () => {
    reads++;
    return { ok: true, proposal: { naming: null, footerBlocks: ["V-footer-a_LOC"], buttonColours: null, templateSlots: null }, meta: { model: "fake", costUsdMicros: 0, latencyMs: 1 } };
  });
  m = {
    check: await import("@/server/actions/page-check"),
    rules: await import("@/server/actions/rules"),
    as: async (role) => {
      const [user] = await db.insert(schema.users).values({ email: `${role}-${randomBytes(4).toString("hex")}@test.test`, name: role, role, passwordHash: "x" }).returning();
      const token = randomBytes(32).toString("hex");
      await db.insert(schema.sessions).values({ userId: user.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 864e5) });
      cookieJar.set("cf_session", token);
    },
  };
});

it("lets retention check a page without being able to import rules from it", async () => {
  await m.as("retention");
  expect(await m.check.listPagesToCheck()).toEqual({ ok: true, pages: [{ id: "200", title: "Knowledge base (VPN)" }] });
  const out = await m.check.checkKnowledgePage("200");
  if (!out.ok) throw new Error(out.error);
  expect(out.report.rules.find((r) => r.section === "footerBlocks")).toMatchObject({ state: "waiting" });
  expect(out.report.gaps).toEqual([{ heading: "Validation", kind: "empty" }]);
  await expect(m.rules.proposeRulesFromConfluence("200")).rejects.toThrow(/role/);
});

it("pays for one AI reading per version of a page", async () => {
  reads = 0;
  await m.check.checkKnowledgePage("200");
  expect(reads).toBe(0);
  PAGES["200"].version = 2;
  await Promise.all([m.check.checkKnowledgePage("200"), m.check.checkKnowledgePage("200")]);
  await m.check.checkKnowledgePage("200");
  expect(reads).toBe(1);
});

it("does not read a page outside the knowledge base, or for a role that does not write pages", async () => {
  expect(await m.check.checkKnowledgePage("900")).toMatchObject({ ok: false, error: expect.stringContaining("not under the knowledge base") });
  await m.as("designer");
  await expect(m.check.checkKnowledgePage("200")).rejects.toThrow(/role/);
});
