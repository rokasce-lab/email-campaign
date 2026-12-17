import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";

/**
 * The control surface.
 *
 * These settings were writable only by the seed script, so changing a length
 * limit or a disclaimer meant a deploy. The risk in handing them to a UI is a
 * malformed object breaking every guardrail on the next save, which is why the
 * validation below matters more than the CRUD.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-admin-"));
process.env.DATA_DIR = dir;
process.env.DATABASE_PATH = path.join(dir, "test.db");

let cookieJar = new Map<string, string>();

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined,
    set: (name: string, value: string) => cookieJar.set(name, value),
    delete: (name: string) => cookieJar.delete(name),
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw Object.assign(new Error(`REDIRECT:${to}`), { digest: `REDIRECT:${to}` });
  },
}));

type Mods = {
  db: typeof import("@/server/db").db;
  schema: typeof import("@/server/db/schema");
  admin: typeof import("@/server/actions/admin");
  config: typeof import("@/server/config");
  auth: typeof import("@/server/auth");
};
let m: Mods;
const ids: Record<string, string> = {};

async function actAs(role: "admin" | "copywriter" | "designer") {
  const token = randomBytes(32).toString("hex");
  await m.db.insert(m.schema.sessions).values({
    userId: ids[role],
    tokenHash: createHash("sha256").update(token).digest("hex"),
    expiresAt: new Date(Date.now() + 864e5),
  });
  cookieJar = new Map([["cf_session", token]]);
}

beforeAll(async () => {
  const dbMod = await import("@/server/db");
  const { migrate } = await import("drizzle-orm/better-sqlite3/migrator");
  migrate(dbMod.db, { migrationsFolder: path.join(process.cwd(), "drizzle") });

  m = {
    db: dbMod.db,
    schema: await import("@/server/db/schema"),
    admin: await import("@/server/actions/admin"),
    config: await import("@/server/config"),
    auth: await import("@/server/auth"),
  };

  const hash = await m.auth.hashPassword("test1234");
  for (const [role, email] of [
    ["admin", "a@adm.test"],
    ["copywriter", "c@adm.test"],
    ["designer", "d@adm.test"],
  ] as const) {
    const [u] = await m.db
      .insert(m.schema.users)
      .values({ email, name: role, role, passwordHash: hash })
      .returning();
    ids[role] = u.id;
  }
});

describe("control surface", () => {
  it("versions the voice charter and hands it to the prompt layer", async () => {
    await actAs("admin");
    await m.admin.updateTextSetting("voiceCharter", "Version one of the charter.");
    expect((await m.config.getConfig()).voiceCharter).toBe(
      "Version one of the charter.",
    );

    await m.admin.updateTextSetting("voiceCharter", "Version two, edited.");
    const [row] = await m.db
      .select()
      .from(m.schema.settings)
      .all()
      .filter((r) => r.key === "voiceCharter");
    // A charter change is an auditable edit, not a silent overwrite.
    expect(row.versionNo).toBe(2);
    expect(row.updatedBy).toBe(ids.admin);
  });

  it("keeps the team's visual rules as an admin wrote them, and the guide's when saved empty", async () => {
    await actAs("admin");
    expect((await m.config.getConfig()).visualRules).toBe(m.config.DEFAULT_VISUAL_RULES);
    await m.admin.updateTextSetting("visualRules", "One benefit per visual.");
    expect((await m.config.getConfig()).visualRules).toBe("One benefit per visual.");
    await m.admin.updateTextSetting("visualRules", "");
    expect((await m.config.getConfig()).visualRules).toBe(m.config.DEFAULT_VISUAL_RULES);

    await actAs("designer");
    await expect(m.admin.updateTextSetting("visualRules", "not allowed")).rejects.toThrow();
  });

  it("refuses a limits object that drops a field the linter reads", async () => {
    await actAs("admin");
    const current = (await m.config.getConfig()).limits;

    const bad = await m.admin.updateJsonSetting(
      "limits",
      JSON.stringify({ subjectMax: 70 }),
    );
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toMatch(/Missing required field/);

    const notJson = await m.admin.updateJsonSetting("limits", "{oops");
    expect(notJson.ok).toBe(false);

    // The stored value is untouched by either rejection.
    expect((await m.config.getConfig()).limits).toEqual(current);

    const good = await m.admin.updateJsonSetting(
      "limits",
      JSON.stringify({ ...current, subjectMax: 65 }),
    );
    expect(good.ok).toBe(true);
    expect((await m.config.getConfig()).limits.subjectMax).toBe(65);
  });

  it("refuses a setting name the action was not made for, whatever the browser sends", async () => {
    await actAs("admin");
    expect(await m.admin.updateJsonSetting("teamRules" as never, "{}")).toEqual({ ok: false, error: "That setting cannot be changed here." });
    await expect(m.admin.updateTextSetting("teamRules" as never, "x")).rejects.toThrow("That setting cannot be changed here.");
  });

  it("keeps the control surface out of reach of other roles", async () => {
    await actAs("designer");
    await expect(
      m.admin.updateTextSetting("voiceCharter", "not allowed"),
    ).rejects.toThrow();
    await expect(m.admin.listDisclaimers()).rejects.toThrow();

    // The copy editor owns the charter and the library, but not the disclaimers.
    await actAs("copywriter");
    await expect(m.admin.listDisclaimers()).rejects.toThrow();
    await expect(m.admin.listExamples()).resolves.toBeInstanceOf(Array);
  });

  it("bumps a disclaimer's version rather than losing the old wording silently", async () => {
    await actAs("admin");
    const form = new FormData();
    form.set("id", "disc-admin-test-v1");
    form.set("label", "Admin test");
    form.set("text", "The first approved wording.");
    await m.admin.upsertDisclaimer(form);

    const again = new FormData();
    again.set("id", "disc-admin-test-v1");
    again.set("label", "Admin test");
    again.set("text", "The second approved wording.");
    await m.admin.upsertDisclaimer(again);

    const rows = await m.admin.listDisclaimers();
    const row = rows.find((d) => d.id === "disc-admin-test-v1")!;
    expect(row.versionNo).toBe(2);
    expect(row.text).toBe("The second approved wording.");

    await m.admin.setDisclaimerActive("disc-admin-test-v1", false);
    const retired = (await m.admin.listDisclaimers()).find(
      (d) => d.id === "disc-admin-test-v1",
    )!;
    // Retired, never deleted: approved copy still references the id.
    expect(retired.active).toBe(false);

    const badId = new FormData();
    badId.set("id", "Disc Admin Test");
    badId.set("label", "x");
    badId.set("text", "y");
    await expect(m.admin.upsertDisclaimer(badId)).rejects.toThrow(/lowercase/);
  });

  it("promotes approved copy as `ok`, never straight to gold", async () => {
    const { briefPayload } = await import("@/lib/schemas/brief");
    const { heypoloEmail, heypoloFacts } = await import("./fixtures");

    const [ws] = await m.db
      .insert(m.schema.workstreams)
      .values({ name: "Promo", slug: "promo" })
      .returning();
    const [campaign] = await m.db
      .insert(m.schema.campaigns)
      .values({
        workstreamId: ws.id,
        name: "Promotable",
        slug: "promotable",
        status: "DONE",
        ownerUserId: ids.copywriter,
      })
      .returning();
    const [brief] = await m.db
      .insert(m.schema.briefs)
      .values({ campaignId: campaign.id })
      .returning();
    const [briefVersion] = await m.db
      .insert(m.schema.briefVersions)
      .values({
        briefId: brief.id,
        versionNo: 1,
        payload: briefPayload.parse({
          campaignName: "Promotable",
          promotedAction: "a",
          mainTg: "b",
          valueForTg: "c",
          mainMessage: "d",
          facts: heypoloFacts,
          matrix: { channels: ["email"], variants: ["A"], sequences: ["main"] },
        }),
        createdBy: ids.admin,
      })
      .returning();
    await m.db
      .update(m.schema.briefs)
      .set({ currentVersionId: briefVersion.id })
      .where((await import("drizzle-orm")).eq(m.schema.briefs.id, brief.id));

    const [item] = await m.db
      .insert(m.schema.contentItems)
      .values({
        campaignId: campaign.id,
        channel: "email",
        touchpointKey: "t1",
        variantKey: "sequence=main|variant=a",
        status: "approved",
      })
      .returning();
    const [version] = await m.db
      .insert(m.schema.contentVersions)
      .values({
        contentItemId: item.id,
        versionNo: 1,
        payload: heypoloEmail(),
        authorType: "human",
        authorUserId: ids.copywriter,
        lint: [],
      })
      .returning();
    await m.db
      .update(m.schema.contentItems)
      .set({ currentVersionId: version.id })
      .where((await import("drizzle-orm")).eq(m.schema.contentItems.id, item.id));

    await actAs("copywriter");
    const { created } = await m.admin.promoteToExample(campaign.id);
    expect(created).toBe(1);

    const examples = await m.admin.listExamples();
    const promoted = examples.find((e) => e.label.startsWith("Promotable"))!;
    // A person decides what is exemplary; promotion alone does not.
    expect(promoted.quality).toBe("ok");

    // Promoting twice does not duplicate the row.
    expect((await m.admin.promoteToExample(campaign.id)).created).toBe(0);

    await m.admin.setExampleQuality(promoted.id, "gold");
    expect(
      (await m.admin.listExamples()).find((e) => e.id === promoted.id)?.quality,
    ).toBe("gold");
  });

  it("refuses to promote a campaign with no approved copy", async () => {
    const [ws] = await m.db
      .insert(m.schema.workstreams)
      .values({ name: "Empty", slug: "empty" })
      .returning();
    const [campaign] = await m.db
      .insert(m.schema.campaigns)
      .values({
        workstreamId: ws.id,
        name: "Nothing approved",
        slug: "nothing-approved",
        status: "DONE",
        ownerUserId: ids.copywriter,
      })
      .returning();

    await actAs("copywriter");
    await expect(m.admin.promoteToExample(campaign.id)).rejects.toThrow(
      /no saved brief|approved/,
    );
  });
});
