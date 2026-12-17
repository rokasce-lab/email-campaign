import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-jirafill-"));
process.env.DATA_DIR = dir;
process.env.DATABASE_PATH = path.join(dir, "test.db");

let cookieJar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined),
    set: (name: string, value: string) => cookieJar.set(name, value),
    delete: (name: string) => cookieJar.delete(name),
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

type Mods = {
  db: typeof import("@/server/db").db;
  schema: typeof import("@/server/db/schema");
  actions: typeof import("@/server/actions/jira");
  fill: typeof import("@/server/jira/fill");
};
let m: Mods;
let userId: string;
let methods: string[];

beforeAll(async () => {
  const dbMod = await import("@/server/db");
  const { migrate } = await import("drizzle-orm/better-sqlite3/migrator");
  migrate(dbMod.db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  m = {
    db: dbMod.db,
    schema: await import("@/server/db/schema"),
    actions: await import("@/server/actions/jira"),
    fill: await import("@/server/jira/fill"),
  };
  [{ id: userId }] = await m.db.insert(m.schema.users).values({ email: "r@jirafill.test", name: "R", role: "retention", passwordHash: "x" }).returning();
});

beforeEach(() => {
  cookieJar = new Map();
  methods = [];
  vi.stubEnv("JIRA_SITE_URL", "https://team.atlassian.net");
  vi.stubEnv("JIRA_EMAIL", "bot@example.com");
  vi.stubEnv("JIRA_API_TOKEN", "ATATT-secret");
  vi.stubEnv("JIRA_PROJECT", "RT");
  vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
    methods.push(init?.method ?? "GET");
    return Response.json({
      fields: { summary: "Promo", status: { name: "To Do", statusCategory: { key: "new" } }, description: null, updated: "x" },
    });
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  m.fill.__setJiraExtractorForTests(null);
});

async function signIn() {
  const token = randomBytes(32).toString("hex");
  await m.db.insert(m.schema.sessions).values({
    userId,
    tokenHash: createHash("sha256").update(token).digest("hex"),
    expiresAt: new Date(Date.now() + 864e5),
  });
  cookieJar = new Map([["cf_session", token]]);
}

describe("fillFromJira", () => {
  it("needs a signed-in user", async () => {
    await expect(m.actions.fillFromJira("RT-1")).rejects.toThrow();
  });

  it("returns what the extractor read from the epic and its tasks, after reading Jira with GET only", async () => {
    await signIn();
    const seen: string[] = [];
    m.fill.__setJiraExtractorForTests(async (sources) => {
      seen.push(sources[0].summary);
      return { ok: true, extracted: { fields: [], notes: ["A/B test"] }, meta: { model: "fake", costUsdMicros: 0, latencyMs: 1, inputTokens: 1 } };
    });
    expect(await m.actions.fillFromJira("rt-1")).toEqual({ ok: true, key: "RT-1", extracted: { fields: [], notes: ["A/B test"] }, read: { tasks: 0, skipped: 0, truncated: 0 } });
    expect(seen).toEqual(["Promo"]);
    expect(new Set(methods)).toEqual(new Set(["GET"]));
  });

  it("does not ask the AI for a ticket outside the project", async () => {
    await signIn();
    const extractor = vi.fn();
    m.fill.__setJiraExtractorForTests(extractor);
    expect(await m.actions.fillFromJira("ABC-1")).toEqual({ ok: false, error: "Only RT-… tickets are read." });
    expect(extractor).not.toHaveBeenCalled();
  });

  it("passes the extractor's error on", async () => {
    await signIn();
    m.fill.__setJiraExtractorForTests(async () => ({ ok: false, error: "AI is off." }));
    expect(await m.actions.fillFromJira("RT-1")).toEqual({ ok: false, error: "AI is off." });
  });
});
