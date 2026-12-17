import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { CampaignDetails } from "@/lib/spec/schema";

/**
 * A details change that drops written copy, on the demo seed's campaigns:
 * the save asks first and changes nothing, a confirmed save removes exactly
 * the copy it showed and saves, and a confirmation that no longer covers what
 * would go asks again.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-remove-copy-"));
const env = { ...process.env, DATA_DIR: dir, DATABASE_PATH: path.join(dir, "app.db"), JOB_RUNNER: "off" };
Object.assign(process.env, env);

let cookieJar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined),
    set: (name: string, value: string) => cookieJar.set(name, value),
    delete: (name: string) => cookieJar.delete(name),
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const tsx = path.join(process.cwd(), "node_modules/tsx/dist/cli.mjs");
const run = (script: string) =>
  execFileSync(process.execPath, [tsx, `src/server/db/${script}`], { env, encoding: "utf8" });

type Mods = {
  db: typeof import("@/server/db").db;
  schema: typeof import("@/server/db/schema");
  auth: typeof import("@/server/auth");
  campaigns: typeof import("@/server/actions/campaigns");
  copy: typeof import("@/server/actions/copy");
};
let m: Mods;

const signInAs = async (email: string) => {
  cookieJar = new Map();
  expect(await m.auth.signIn(email, "demo1234")).not.toBeNull();
};

const idOf = async (name: string) => (await m.campaigns.listCampaigns()).find((c) => c.name === name)!.id;
const rows = async (campaignId: string) => {
  const { eq } = await import("drizzle-orm");
  const s = m.schema;
  return {
    items: await m.db.select().from(s.contentItems).where(eq(s.contentItems.campaignId, campaignId)),
    versions: await m.db
      .select({ id: s.contentVersions.id, itemId: s.contentVersions.contentItemId })
      .from(s.contentVersions)
      .innerJoin(s.contentItems, eq(s.contentItems.id, s.contentVersions.contentItemId))
      .where(eq(s.contentItems.campaignId, campaignId)),
    renders: await m.db.select().from(s.renders).where(eq(s.renders.campaignId, campaignId)),
    comments: await m.db.select().from(s.comments).where(eq(s.comments.campaignId, campaignId)),
    events: await m.db.select().from(s.events).where(eq(s.events.campaignId, campaignId)),
  };
};

beforeAll(async () => {
  run("migrate.ts");
  run("seed.ts");
  run("seed-demo.ts");
  m = {
    db: (await import("@/server/db")).db,
    schema: await import("@/server/db/schema"),
    auth: await import("@/server/auth"),
    campaigns: await import("@/server/actions/campaigns"),
    copy: await import("@/server/actions/copy"),
  };
  await signInAs("retention@nordsec.com");
}, 180_000);

describe("dropping two reminders whose copy is written", () => {
  let id: string;
  let reminders: string[];
  let threeDays: CampaignDetails;

  beforeAll(async () => {
    id = await idOf("Renewal_EarlyRenewal-26Q4_LT");
    await m.campaigns.moveCampaign(id, "DETAILS");
    const spec = (await m.copy.currentSpec(id))!;
    threeDays = { ...spec.details, offerDuration: { choice: "three_days", other: "" } };
    const { items } = await rows(id);
    reminders = items.filter((i) => i.touchpointKey.startsWith("reminder_")).map((i) => i.id).sort();
    expect(reminders).toHaveLength(4);
    expect(items.every((i) => i.currentVersionId)).toBe(true);
  });

  it("asks first, naming each item, and changes nothing", async () => {
    const before = await rows(id);
    const spec = await m.copy.currentSpec(id);

    const result = await m.campaigns.saveDetails(id, threeDays);

    expect(result).toEqual({
      status: "needs_confirmation",
      items: expect.arrayContaining([
        expect.objectContaining({ label: "Reminder 1 · EMAIL · Main" }),
        expect.objectContaining({ label: "Reminder 1 · EMAIL · DP" }),
        expect.objectContaining({ label: "Reminder 2 · EMAIL · Main" }),
        expect.objectContaining({ label: "Reminder 2 · EMAIL · DP" }),
      ]),
    });
    if (result.status !== "needs_confirmation") throw new Error("expected a confirmation");
    expect(result.items.map((i) => i.id).sort()).toEqual(reminders);
    expect(await m.copy.currentSpec(id)).toEqual(spec);
    expect(await rows(id)).toEqual(before);
  });

  it("asks again when the confirmation does not cover everything that would go", async () => {
    const before = await rows(id);
    const result = await m.campaigns.saveDetails(id, threeDays, undefined, reminders.slice(1));
    expect(result.status).toBe("needs_confirmation");
    if (result.status !== "needs_confirmation") throw new Error("expected a confirmation");
    expect(result.items.map((i) => i.id).sort()).toEqual(reminders);
    expect(await rows(id)).toEqual(before);
  });

  it("removes exactly that copy with what hangs off it, keeps the rest, and saves", async () => {
    const { eq } = await import("drizzle-orm");
    const s = m.schema;
    const retention = (await m.db.query.users.findFirst({ where: eq(s.users.email, "retention@nordsec.com") }))!;
    const before = await rows(id);
    const kept = before.items.filter((i) => !reminders.includes(i.id));
    const comment = (targetId: string) => ({
      campaignId: id,
      targetType: "content_version" as const,
      targetId,
      reasonCode: "other" as const,
      body: "note",
      authorUserId: retention.id,
    });
    const goneVersion = before.versions.find((v) => reminders.includes(v.itemId))!.id;
    const keptVersion = before.versions.find((v) => !reminders.includes(v.itemId))!.id;
    await m.db.insert(s.comments).values([comment(goneVersion), comment(keptVersion)]);
    const goneRender = before.renders.find((r) => reminders.includes(r.contentItemId));
    if (goneRender)
      await m.db.insert(s.comments).values({ ...comment(goneRender.id), targetType: "render" });
    // An unwritten cell under a dropped send is not copy: it is not listed, and goes quietly.
    await m.db
      .insert(s.contentItems)
      .values({ campaignId: id, touchpointKey: "reminder_1", channel: "push", variantKey: "-", status: "draft" });

    const result = await m.campaigns.saveDetails(id, threeDays, undefined, reminders);

    expect(result.status).toBe("saved");
    expect((await m.copy.currentSpec(id))?.details.offerDuration.choice).toBe("three_days");
    const after = await rows(id);
    expect(after.items.filter((i) => i.currentVersionId).map((i) => i.id).sort()).toEqual(kept.map((i) => i.id).sort());
    expect(after.items.filter((i) => i.currentVersionId)).toEqual(kept);
    expect(after.versions.filter((v) => reminders.includes(v.itemId))).toEqual([]);
    expect(after.versions).toEqual(before.versions.filter((v) => !reminders.includes(v.itemId)));
    expect(after.renders).toEqual(before.renders.filter((r) => !reminders.includes(r.contentItemId)));
    expect(after.comments.map((c) => c.targetId)).toEqual(
      expect.not.arrayContaining([goneVersion, goneRender?.id ?? goneVersion]),
    );
    expect(after.comments.map((c) => c.targetId)).toContain(keptVersion);

    const removed = after.events.filter((e) => e.type === "content.items_removed");
    expect(removed).toHaveLength(1);
    expect(removed[0]).toMatchObject({ actorId: retention.id });
    expect((removed[0].payload as { labels: string[] }).labels.sort()).toEqual([
      "Reminder 1 · EMAIL · DP",
      "Reminder 1 · EMAIL · Main",
      "Reminder 2 · EMAIL · DP",
      "Reminder 2 · EMAIL · Main",
    ]);

    const { syncContentItems } = await import("@/server/copy/sync-items");
    m.db.transaction((tx) => syncContentItems(tx, id, retention.id));
    expect((await rows(id)).items.some((i) => i.touchpointKey === "reminder_1")).toBe(false);
  });
});

describe("switching DP on over written copy", () => {
  it("asks to remove every send's copy, since each splits into Main and DP", async () => {
    const id = await idOf("Renewal_Upgrade-Complete_LT");
    await m.campaigns.moveCampaign(id, "DETAILS");
    const spec = (await m.copy.currentSpec(id))!;
    const before = await rows(id);
    const written = before.items.filter((i) => i.currentVersionId);
    expect(written.length).toBeGreaterThan(0);

    const result = await m.campaigns.saveDetails(id, {
      ...spec.details,
      deal: { ...spec.details.deal, dpText: "the 2-year Complete plan at a special price" },
    });

    expect(result.status).toBe("needs_confirmation");
    if (result.status !== "needs_confirmation") throw new Error("expected a confirmation");
    expect(result.items.map((i) => i.id).sort()).toEqual(written.map((i) => i.id).sort());
    expect(result.items.map((i) => i.label)).toContain("Main · EMAIL · A · Main");
    expect(await m.copy.currentSpec(id)).toEqual(spec);
    expect(await rows(id)).toEqual(before);
  });
});

describe("the other brief saves", () => {
  it("still refuse a change that drops copy, naming it in plain words", async () => {
    const id = await idOf("Renewal_Upgrade-Complete_LT");
    const version = (await m.copy.currentBriefVersion(id))!;
    const { writeBriefVersion } = await import("@/server/brief/write-version");
    const { specToBrief } = await import("@/lib/spec/to-brief");
    const { eq } = await import("drizzle-orm");
    const user = (await m.db.query.users.findFirst({ where: eq(m.schema.users.email, "retention@nordsec.com") }))!;
    const next = structuredClone(version.spec!);
    next.details.deal.dpText = "a special price";
    await expect(writeBriefVersion(user, id, specToBrief(next), next, "anywhere")).rejects.toThrow(
      /^This change would remove the copy written for Main · EMAIL · A · Main, Reminder · EMAIL · A · Main\. Nothing was saved\.$/,
    );
  });
});
