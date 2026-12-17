import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { asLegacyCampaign } from "./legacy-campaign";

/**
 * Step 1's sign-off, through the real server actions: the requester's move to
 * Visuals records the sign-off, an incomplete brief or the wrong role is
 * refused before anything moves, and entering Preview creates the copy grid
 * once.
 *
 * The second half covers "add to the fact sheet from a finding": the brief
 * version is written, the item is re-checked, and the campaign is dragged
 * back to the details, from where signing off again resumes it.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-approve-"));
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
  campaigns: typeof import("@/server/actions/campaigns");
  copy: typeof import("@/server/actions/copy");
  builder: typeof import("@/lib/brief-builder");
  brief: typeof import("@/lib/schemas/brief");
  blank: typeof import("@/lib/schemas/blank");
};
let m: Mods;
const ids: Record<string, string> = {};

async function actAs(role: "retention" | "copywriter" | "admin") {
  const token = randomBytes(32).toString("hex");
  await m.db.insert(m.schema.sessions).values({
    userId: ids[role],
    tokenHash: createHash("sha256").update(token).digest("hex"),
    expiresAt: new Date(Date.now() + 864e5),
  });
  cookieJar = new Map([["cf_session", token]]);
}

async function createCampaign(name: string): Promise<string> {
  await actAs("retention");
  const form = new FormData();
  form.set("name", name);
  form.set("workstreamId", ids.workstream);
  const created = await m.campaigns.createCampaign(form);
  if (!created.ok) throw new Error(created.error);
  const all = await m.campaigns.listCampaigns();
  return all.find((c) => c.name === name)!.id;
}

/** Verticals A/B, one send with an email — complete, no per-vertical prices. */
function completeBrief() {
  let b = m.brief.briefPayload.parse({
    campaignName: "Approve test",
    promotedAction: "Renew",
    mainTg: "Users",
    valueForTg: "Savings",
    mainMessage: "Renew early.",
    templateKey: "standard-no-image",
    facts: { priceMonthly: "$4.89/month", disclaimerIds: ["disc-test-v1"] },
  });
  b = m.builder.setLandingPage(b, "https://example.com/plans");
  b = m.builder.togglePreset(b, "verticals", true);
  b = m.builder.addSend(b, { key: "s1", name: "Send one", channels: ["email", "push"] });
  return b;
}

const status = async (id: string) =>
  (await m.db.query.campaigns.findFirst({ where: (c, { eq }) => eq(c.id, id) }))!.status;
const eventTypes = async (id: string) =>
  (await m.campaigns.campaignEvents(id, 100)).map((e) => e.type).reverse();

beforeAll(async () => {
  const dbMod = await import("@/server/db");
  const { migrate } = await import("drizzle-orm/better-sqlite3/migrator");
  migrate(dbMod.db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  m = {
    db: dbMod.db,
    schema: await import("@/server/db/schema"),
    campaigns: await import("@/server/actions/campaigns"),
    copy: await import("@/server/actions/copy"),
    builder: await import("@/lib/brief-builder"),
    brief: await import("@/lib/schemas/brief"),
    blank: await import("@/lib/schemas/blank"),
  };
  const auth = await import("@/server/auth");
  const hash = await auth.hashPassword("test1234");
  for (const [role, email] of [["retention", "r@a.test"], ["copywriter", "c@a.test"], ["admin", "a@a.test"]] as const) {
    const [u] = await m.db.insert(m.schema.users).values({ email, name: role, role, passwordHash: hash }).returning();
    ids[role] = u.id;
  }
  const [ws] = await m.db.insert(m.schema.workstreams).values({ name: "A", slug: "a" }).returning();
  ids.workstream = ws.id;
  await m.db.insert(m.schema.disclaimers).values({
    id: "disc-test-v1",
    label: "Test disclaimer",
    text: "Services are subscription based and will automatically renew unless canceled.",
  });
  const registry = await import("@/server/templates/registry");
  const { eq } = await import("drizzle-orm");
  for (const key of registry.TEMPLATE_KEYS) {
    const [def] = await m.db.insert(m.schema.templateDefinitions).values({ key, name: registry.TEMPLATES[key].name }).returning();
    const [v] = await m.db.insert(m.schema.templateVersions).values({
      templateDefinitionId: def.id, versionNo: 1, slotSchema: registry.TEMPLATES[key].slotSchema,
      sourceRef: `layouts/${key}.hbs`, sourceHash: registry.templateSourceHash(),
    }).returning();
    await m.db.update(m.schema.templateDefinitions).set({ currentVersionId: v.id }).where(eq(m.schema.templateDefinitions.id, def.id));
  }
});

describe("signing off the details", () => {
  it("refuses incomplete details and moves nothing", async () => {
    const id = await createCampaign("Incomplete");
    await expect(m.campaigns.moveCampaign(id, "VISUALS")).rejects.toThrow(/still need: .*Main TG/);
    expect(await status(id)).toBe("DETAILS");
  });

  it("refuses a copywriter", async () => {
    const id = await createCampaign("Wrong role");
    await asLegacyCampaign(m.db, m.schema, id);
    await m.campaigns.saveBrief(id, completeBrief());
    await actAs("copywriter");
    await expect(m.campaigns.moveCampaign(id, "VISUALS")).rejects.toThrow(/cannot move/);
    expect(await status(id)).toBe("DETAILS");
  });

  it("records the sign-off with the move, and creates the items on entering Preview", async () => {
    const id = await createCampaign("Happy path");
    await asLegacyCampaign(m.db, m.schema, id);
    await m.campaigns.saveBrief(id, completeBrief());
    const before = (await eventTypes(id)).length;

    await m.campaigns.moveCampaign(id, "VISUALS", "looks right");
    await m.campaigns.moveCampaign(id, "PREVIEW");
    expect(await status(id)).toBe("PREVIEW");
    expect(await m.copy.itemsForCampaign(id)).toHaveLength(4); // 2 emails + 2 push

    const events = (await eventTypes(id)).slice(before);
    expect(events).toEqual([
      "approval.recorded",
      "campaign.transition",
      "campaign.transition",
      "content.items_created",
    ]);
    const approvals = await m.campaigns.approvalsForCampaign(id);
    const live = approvals.filter((a) => a.gate === "brief" && !a.voidedAt);
    expect(live).toHaveLength(1);
    expect(live[0].note).toBe("looks right");
  });

  it("is idempotent once Preview is open", async () => {
    const id = (await m.campaigns.listCampaigns()).find((c) => c.name === "Happy path")!.id;
    await m.campaigns.moveCampaign(id, "PREVIEW");
    expect(await status(id)).toBe("PREVIEW");
    expect(await m.copy.itemsForCampaign(id)).toHaveLength(4);
  });

  it("voids the sign-off on the way back and takes a fresh one on the way forward", async () => {
    const id = await createCampaign("Back and forth");
    await asLegacyCampaign(m.db, m.schema, id);
    await m.campaigns.saveBrief(id, completeBrief());
    await m.campaigns.moveCampaign(id, "VISUALS");
    await m.campaigns.moveCampaign(id, "DETAILS");
    await m.campaigns.moveCampaign(id, "VISUALS");
    const approvals = (await m.campaigns.approvalsForCampaign(id)).filter((a) => a.gate === "brief");
    expect(approvals).toHaveLength(2);
    expect(approvals.filter((a) => !a.voidedAt)).toHaveLength(1);
  });
});

describe("addQuotableFact", () => {
  it("adds the value, re-checks the item, and drags the campaign back to the details", async () => {
    const id = (await m.campaigns.listCampaigns()).find((c) => c.name === "Happy path")!.id;
    const items = await m.copy.itemsForCampaign(id);
    const email = items.find((i) => i.channel === "email")!;

    // An admin quotes a total the fact sheet does not hold.
    await actAs("admin");
    const payload = m.blank.blankPayload("email");
    if (payload.channel !== "email") throw new Error("expected email");
    payload.subjectOptions[0].text = "Renew early";
    payload.body.opening.text = "Renew now for $117.36 in total.";
    const saved = await m.copy.saveCopyVersion({ contentItemId: email.id, payload });
    expect(saved.findings.some((f) => f.rule === "numeric_grounding" && f.span === "$117.36")).toBe(true);

    // The requester adds it from the finding.
    await actAs("retention");
    const result = await m.campaigns.addQuotableFact({ campaignId: id, contentItemId: email.id, value: "$117.36" });
    if (!result.ok) throw new Error(result.reason);
    expect(result.findings!.some((f) => f.rule === "numeric_grounding" && f.span === "$117.36")).toBe(false);
    expect(result.revertedToDetails).toBe(true);
    expect(await status(id)).toBe("DETAILS");

    const brief = await m.copy.currentBrief(id);
    expect(brief!.facts.priceTotal).toBe("$117.36");

    // No copy version was written by the re-check; signing off again resumes.
    const versions = await m.copy.versionHistory(email.id);
    expect(versions).toHaveLength(1);
    await m.campaigns.moveCampaign(id, "VISUALS");
    await m.campaigns.moveCampaign(id, "PREVIEW");
    expect(await status(id)).toBe("PREVIEW");
  });

  it("refuses a copywriter", async () => {
    const id = (await m.campaigns.listCampaigns()).find((c) => c.name === "Happy path")!.id;
    await actAs("copywriter");
    await expect(m.campaigns.addQuotableFact({ campaignId: id, value: "42" })).rejects.toThrow(/Requester role/);
  });
});

describe("a brief save over written copy", () => {
  it("refuses a variant change that would drop a written cell, allows it before anything is written", async () => {
    const id = (await m.campaigns.listCampaigns()).find((c) => c.name === "Happy path")!.id;
    await actAs("retention");
    // The details are only edited at the details step; put the campaign there by hand.
    const { eq } = await import("drizzle-orm");
    await m.db.update(m.schema.campaigns).set({ status: "DETAILS" }).where(eq(m.schema.campaigns.id, id));
    const current = (await m.copy.currentBrief(id))!;

    // Adding "Price shown / DP" doubles the email grid; the written A email no
    // longer exists as a cell.
    const withPricing = m.builder.togglePreset(current, "pricing", true);
    await expect(m.campaigns.saveBrief(id, withPricing)).rejects.toThrow(/This change would remove the copy written for .*Nothing was saved/);

    // Saving the email by hand started the push from it, so unticking push would drop copy too.
    const noPush = m.builder.setSendChannels(current, "s1", ["email"]);
    await expect(m.campaigns.saveBrief(id, noPush)).rejects.toThrow(/would remove the copy written for .*PUSH/);

    // With no push written, unticking it is fine. Its empty items are pruned.
    const pushes = (await m.copy.itemsForCampaign(id)).filter((i) => i.channel === "push");
    for (const push of pushes) {
      await m.db.update(m.schema.contentItems).set({ currentVersionId: null }).where(eq(m.schema.contentItems.id, push.id));
      await m.db.delete(m.schema.contentVersions).where(eq(m.schema.contentVersions.contentItemId, push.id));
    }
    await expect(m.campaigns.saveBrief(id, noPush)).resolves.toBeTruthy();
    const { syncContentItems } = await import("@/server/copy/sync-items");
    m.db.transaction((tx) => syncContentItems(tx, id, ids.retention));
    const items = await m.copy.itemsForCampaign(id);
    expect(items.map((i) => i.channel).sort()).toEqual(["email", "email"]);
  });
});
