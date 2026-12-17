import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { asLegacyCampaign } from "./legacy-campaign";

/**
 * The end-to-end lifecycle: DETAILS → DONE, through the real server actions
 * against a real database. A demo seed that writes rows directly bypasses the
 * state machine, so only this proves the sign-offs are reachable.
 *
 * Only Next's request context is mocked. Auth, guards, guardrails, versioning,
 * assembly and validation all run for real.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-lifecycle-"));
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
  comments: typeof import("@/server/actions/comments");
  assets: typeof import("@/server/actions/assets");
  render: typeof import("@/server/actions/render");
  auth: typeof import("@/server/auth");
};
let m: Mods;
const ids: Record<string, string> = {};
let campaignId = "";

/** Signs in as one of the seeded roles by planting a real session row. */
async function actAs(role: "retention" | "copywriter" | "designer" | "developer" | "admin") {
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
    campaigns: await import("@/server/actions/campaigns"),
    copy: await import("@/server/actions/copy"),
    comments: await import("@/server/actions/comments"),
    assets: await import("@/server/actions/assets"),
    render: await import("@/server/actions/render"),
    auth: await import("@/server/auth"),
  };

  const hash = await m.auth.hashPassword("test1234");
  for (const [role, email] of [
    ["retention", "r@t.test"],
    ["copywriter", "c@t.test"],
    ["designer", "d@t.test"],
    ["developer", "v@t.test"],
    ["admin", "a@t.test"],
  ] as const) {
    const [u] = await m.db
      .insert(m.schema.users)
      .values({ email, name: role, role, passwordHash: hash })
      .returning();
    ids[role] = u.id;
  }

  const [ws] = await m.db
    .insert(m.schema.workstreams)
    .values({ name: "Test", slug: "test" })
    .returning();
  ids.workstream = ws.id;

  await m.db.insert(m.schema.disclaimers).values({
    id: "disc-test-v1",
    label: "Test disclaimer",
    text: "Services are subscription based and will automatically renew unless canceled.",
  });

  // Register the templates exactly as the real seed does.
  const registry = await import("@/server/templates/registry");
  for (const key of registry.TEMPLATE_KEYS) {
    const [def] = await m.db
      .insert(m.schema.templateDefinitions)
      .values({ key, name: registry.TEMPLATES[key].name })
      .returning();
    const [v] = await m.db
      .insert(m.schema.templateVersions)
      .values({
        templateDefinitionId: def.id,
        versionNo: 1,
        slotSchema: registry.TEMPLATES[key].slotSchema,
        sourceRef: `layouts/${key}.hbs`,
        sourceHash: registry.templateSourceHash(),
      })
      .returning();
    await m.db
      .update(m.schema.templateDefinitions)
      .set({ currentVersionId: v.id })
      .where(await import("drizzle-orm").then((d) => d.eq(m.schema.templateDefinitions.id, def.id)));
  }
});

const status = async () =>
  (await m.campaigns.getCampaign(campaignId))?.status ?? "";

const field = (text: string) => ({
  text,
  source: "human" as const,
  status: "draft" as const,
  locked: false,
  lastEditedBy: null,
});

describe("campaign lifecycle, details to done", () => {
  it("creates a campaign", async () => {
    await actAs("retention");
    const form = new FormData();
    form.set("name", "Lifecycle Test Campaign");
    form.set("workstreamId", ids.workstream);
    form.set("quarterTag", "26Q3");

    const created = await m.campaigns.createCampaign(form);
    if (!created.ok) throw new Error(created.error);

    const all = await m.campaigns.listCampaigns();
    expect(all).toHaveLength(1);
    campaignId = all[0].id;
    await asLegacyCampaign(m.db, m.schema, campaignId);
    expect(await status()).toBe("DETAILS");
  });

  it("refuses to sign off incomplete details", async () => {
    await expect(
      m.campaigns.moveCampaign(campaignId, "VISUALS"),
    ).rejects.toThrow(/details still need/);
  });

  it("signs off complete details and opens Preview with the copy grid", async () => {
    const { briefPayload } = await import("@/lib/schemas/brief");
    const payload = briefPayload.parse({
      campaignName: "Lifecycle Test Campaign",
      promotedAction: "Get the thing",
      mainTg: "Everyone",
      valueForTg: "Value",
      mainMessage: "The message",
      templateKey: "standard-with-image",
      facts: {
        productName: "Thing",
        priceMonthly: "$0.99/month",
        priceTotal: "$11.88",
        couponCode: "NORDVIP",
        offerWindowDays: [5, 3, 1],
        vatNote: "VAT may apply",
        urls: [{ key: "url_primary", url: "https://example.com/offer", label: "" }],
        disclaimerIds: ["disc-test-v1"],
        extra: [],
      },
      matrix: { channels: ["email"], variants: ["A"], sequences: ["main"] },
    });

    const { missing } = await m.campaigns.saveBrief(campaignId, payload);
    expect(missing).toEqual([]);

    // The details sign-off is the requester's.
    await actAs("copywriter");
    await expect(
      m.campaigns.moveCampaign(campaignId, "VISUALS"),
    ).rejects.toThrow(/cannot move/);

    await actAs("retention");
    await m.campaigns.moveCampaign(campaignId, "VISUALS");
    expect(await status()).toBe("VISUALS");
    const signed = (await m.campaigns.approvalsForCampaign(campaignId)).filter(
      (a) => a.gate === "brief" && !a.voidedAt,
    );
    expect(signed).toHaveLength(1);

    await m.campaigns.moveCampaign(campaignId, "PREVIEW");
    expect(await status()).toBe("PREVIEW");
  });

  it("created the content items on entering Preview", async () => {
    expect(await m.copy.itemsForCampaign(campaignId)).toHaveLength(1);
    // Re-running is a no-op rather than a duplicate.
    expect(await m.copy.createContentItems(campaignId)).toBe(0);
  });

  it("blocks review while copy has a blocking guardrail failure", async () => {
    await actAs("admin");
    const [item] = await m.copy.itemsForCampaign(campaignId);

    const result = await m.copy.saveCopyVersion({
      contentItemId: item.id,
      // $0.98 is not in the fact sheet, and the offer line drops the code.
      payload: goodCopy({ offerLine: "Get it for $0.98/month." }),
    });
    expect(result.blocking).toBeGreaterThan(0);

    await actAs("retention");
    await expect(
      m.campaigns.moveCampaign(campaignId, "COPY_REVIEW"),
    ).rejects.toThrow(/^Fix these first: .+ · EMAIL .*: /);
  });

  it("lets the requester fix a line themselves and send the copy on, approving nothing", async () => {
    await actAs("retention");
    const [item] = await m.copy.itemsForCampaign(campaignId);
    const result = await m.copy.saveCopyVersion({
      contentItemId: item.id,
      payload: goodCopy(),
    });
    expect(result.blocking).toBe(0);
    const [saved] = await m.copy.itemsForCampaign(campaignId);
    expect(saved.version?.authorType).toBe("human");
    expect(saved.version?.authorUserId).toBe(ids.retention);
    await expect(m.copy.setItemStatuses([item.id], "approved")).rejects.toThrow(/only an admin can approve/);

    await m.campaigns.moveCampaign(campaignId, "COPY_REVIEW");
    expect(await status()).toBe("COPY_REVIEW");
  });

  it("carries a change request through the comment loop", async () => {
    // Sending copy back to Preview is guarded on an open comment.
    await actAs("copywriter");
    await expect(
      m.campaigns.moveCampaign(campaignId, "PREVIEW"),
    ).rejects.toThrow(/at least one comment/);

    const [item] = await m.copy.itemsForCampaign(campaignId);
    const versionId = item.currentVersionId!;

    // A comment written before every comment blocked does not open the
    // transition: the guard reads the blocking column.
    await m.db.insert(m.schema.comments).values({
      campaignId,
      targetType: "content_version",
      targetId: versionId,
      fieldPath: "header",
      reasonCode: "tone",
      body: "Nice to have: warmer opening.",
      blocking: false,
      feedToAi: true,
      authorUserId: ids.copywriter,
    });
    await expect(
      m.campaigns.moveCampaign(campaignId, "PREVIEW"),
    ).rejects.toThrow(/at least one comment/);

    // A plain comment is open, goes to the AI, and opens it.
    const { id: blockingId } = await m.comments.addComment({
      campaignId,
      targetType: "content_version",
      targetId: versionId,
      fieldPath: "body.offerLine",
      body: "Legal wants the renewal wording spelled out.",
    });

    await m.campaigns.moveCampaign(campaignId, "PREVIEW");
    expect(await status()).toBe("PREVIEW");

    // A comment anchors to the bytes it was written against.
    const stale = await m.comments.commentsForCampaign(campaignId);
    expect(stale.every((c) => c.current)).toBe(true);
    expect(stale.filter((c) => c.contentItemId === item.id)).toHaveLength(2);
    expect(stale.find((c) => c.id === blockingId)).toMatchObject({ blocking: true, feedToAi: true });

    // The requester sends it back, and the sign-off still refuses while the
    // comment is open.
    await actAs("retention");
    await m.campaigns.moveCampaign(campaignId, "COPY_REVIEW");
    await actAs("copywriter");
    await m.copy.setItemStatus(item.id, "approved");
    await expect(
      m.campaigns.moveCampaign(campaignId, "OUTPUT"),
    ).rejects.toThrow(/unresolved comment/);

    await m.comments.resolveComment(blockingId);
    const after = await m.comments.commentsForCampaign(campaignId);
    expect(after.filter((c) => !c.resolvedAt && c.blocking)).toHaveLength(0);
  });

  it("refuses a comment anchored to a superseded version", async () => {
    const [item] = await m.copy.itemsForCampaign(campaignId);
    const superseded = item.currentVersionId!;

    await actAs("copywriter");
    await m.copy.saveCopyVersion({ contentItemId: item.id, payload: goodCopy() });

    await actAs("retention");
    await expect(
      m.comments.addComment({
        campaignId,
        targetType: "content_version",
        targetId: superseded,
        fieldPath: null,
        body: "Stale anchor.",
      }),
    ).rejects.toThrow(/replaced by a newer version/);

    // The earlier comments now read as history rather than live objections.
    const rows = await m.comments.commentsForCampaign(campaignId);
    expect(rows.some((c) => !c.current)).toBe(true);
  });

  it("takes the copy sign-off from the copywriter only", async () => {
    await actAs("copywriter");
    const [item] = await m.copy.itemsForCampaign(campaignId);
    await m.copy.setItemStatus(item.id, "approved");

    for (const role of ["designer", "retention"] as const) {
      await actAs(role);
      await expect(
        m.campaigns.moveCampaign(campaignId, "OUTPUT"),
      ).rejects.toThrow(/cannot move/);
    }

    await actAs("copywriter");
    await m.campaigns.moveCampaign(campaignId, "OUTPUT", "Voice checked.");
    expect(await status()).toBe("OUTPUT");

    const live = (await m.campaigns.approvalsForCampaign(campaignId)).filter(
      (a) => a.gate === "copy" && !a.voidedAt,
    );
    expect(live.map((a) => a.approverId)).toEqual([ids.copywriter]);
    expect(live[0].note).toBe("Voice checked.");

    // The signed-off copy joins the example library as "ok"; a person marks gold.
    const items = await m.copy.itemsForCampaign(campaignId);
    const examples = await m.db.query.exampleLibrary.findMany();
    const mine = examples.filter((e) => e.workstreamId !== null && e.approvedCopyPayload && e.source === "promoted_from_campaign");
    expect(mine).toHaveLength(items.length);
    expect(mine.every((e) => e.quality === "ok")).toBe(true);
  });

  it("checks an uploaded hero against its spec", async () => {
    await actAs("designer");
    await m.assets.createAssetSlot(campaignId, "hero", "Hero image");

    const [asset] = await m.assets.assetsForCampaign(campaignId);

    // A 1200x675 PNG, produced rather than fixtured so the spec check is real.
    const sharp = (await import("sharp")).default;
    const png = await sharp({
      create: { width: 1200, height: 675, channels: 3, background: "#4687ff" },
    })
      .png()
      .toBuffer();

    const form = new FormData();
    form.set("assetId", asset.id);
    form.set("altText", "A blue rectangle");
    form.set("file", new File([new Uint8Array(png)], "hero.png", { type: "image/png" }));
    await m.assets.uploadAssetVersion(form);

    // Wrong dimensions are refused.
    const small = await sharp({
      create: { width: 100, height: 100, channels: 3, background: "#000" },
    })
      .png()
      .toBuffer();
    const badForm = new FormData();
    badForm.set("assetId", asset.id);
    badForm.set("altText", "Too small");
    badForm.set("file", new File([new Uint8Array(small)], "s.png", { type: "image/png" }));
    await expect(m.assets.uploadAssetVersion(badForm)).rejects.toThrow(/100×100/);

    await m.assets.approveAsset(asset.id);
  });

  it("assembles and validates at Output", async () => {
    await actAs("developer");
    const result = await m.render.assembleCampaign(campaignId);
    expect(result.failed).toBe(0);
    expect(result.rendered).toBe(1);
    expect(await status()).toBe("OUTPUT");
  });

  it("reaches DONE when the requester marks it exported", async () => {
    await actAs("developer");
    await expect(m.campaigns.moveCampaign(campaignId, "DONE")).rejects.toThrow(/cannot move/);

    await actAs("retention");
    await m.campaigns.moveCampaign(campaignId, "DONE");
    expect(await status()).toBe("DONE");
  });

  it("voids the copy sign-off when the copy is reopened and edited", async () => {
    // A fresh campaign, taken to Output, then edited.
    await actAs("retention");
    const form = new FormData();
    form.set("name", "Void Test");
    form.set("workstreamId", ids.workstream);
    const created = await m.campaigns.createCampaign(form);
    if (!created.ok) throw new Error(created.error);
    const all = await m.campaigns.listCampaigns();
    const second = all.find((c) => c.name === "Void Test")!;
    await asLegacyCampaign(m.db, m.schema, second.id);

    const { briefPayload } = await import("@/lib/schemas/brief");
    await m.campaigns.saveBrief(
      second.id,
      briefPayload.parse({
        campaignName: "Void Test",
        promotedAction: "x",
        mainTg: "y",
        valueForTg: "z",
        mainMessage: "m",
        // The same fact sheet as the first campaign — goodCopy() quotes
        // $11.88 and "VAT may apply", and grounding rejects anything absent.
        facts: {
          productName: "Thing",
          priceMonthly: "$0.99/month",
          priceTotal: "$11.88",
          couponCode: "NORDVIP",
          offerWindowDays: [5, 3, 1],
          vatNote: "VAT may apply",
          urls: [{ key: "url_primary", url: "https://example.com/offer", label: "" }],
          disclaimerIds: ["disc-test-v1"],
        },
        matrix: { channels: ["email"], variants: ["A"], sequences: ["main"] },
      }),
    );
    await m.campaigns.moveCampaign(second.id, "VISUALS");
    await m.campaigns.moveCampaign(second.id, "PREVIEW");

    await actAs("admin");
    const [item] = await m.copy.itemsForCampaign(second.id);
    await m.copy.saveCopyVersion({ contentItemId: item.id, payload: goodCopy() });
    await actAs("retention");
    await m.campaigns.moveCampaign(second.id, "COPY_REVIEW");
    await actAs("copywriter");
    await m.copy.setItemStatus(item.id, "approved");
    await m.campaigns.moveCampaign(second.id, "OUTPUT");
    expect((await m.campaigns.getCampaign(second.id))?.status).toBe("OUTPUT");

    // Output is read only for everyone; the way to change signed-off copy is to reopen it.
    const [fresh] = await m.copy.itemsForCampaign(second.id);
    await expect(
      m.copy.saveCopyVersion({
        contentItemId: fresh.id,
        payload: goodCopy({ header: "A different header entirely" }),
      }),
    ).rejects.toThrow(/read only at Output/);
    await actAs("retention");
    await m.campaigns.moveCampaign(second.id, "COPY_REVIEW");

    await actAs("copywriter");
    await m.copy.saveCopyVersion({
      contentItemId: fresh.id,
      payload: goodCopy({ header: "A different header entirely" }),
    });

    expect((await m.campaigns.getCampaign(second.id))?.status).toBe("COPY_REVIEW");
    const approvals = await m.campaigns.approvalsForCampaign(second.id);
    expect(approvals.filter((a) => a.gate === "copy").every((a) => a.voidedAt)).toBe(
      true,
    );
  });

  it("shows the copywriter only what changed since their own sign-off", async () => {
    // §5.4: an approver shown the whole document re-reads none of it. The copy
    // on "Void Test" was signed off and then the header changed, so the
    // copywriter should be pointed at that one field.
    const all = await m.campaigns.listCampaigns();
    const second = all.find((c) => c.name === "Void Test")!;

    const copywriterDiff = await m.campaigns.diffSinceLastApproval({
      campaignId: second.id,
      gate: "copy",
      userId: ids.copywriter,
    });
    expect(copywriterDiff.firstReview).toBe(false);
    expect(copywriterDiff.diffs).toHaveLength(1);
    expect(copywriterDiff.diffs[0].path).toContain("header");
    expect(copywriterDiff.diffs[0].after).toBe("A different header entirely");
    // The word-level diff is what makes a small edit visible at all.
    expect(copywriterDiff.diffs[0].words.some((w) => w.removed)).toBe(true);

    // Someone who has never signed off this gate is told to read all of it,
    // rather than being shown an empty diff that implies nothing changed.
    const designerDiff = await m.campaigns.diffSinceLastApproval({
      campaignId: second.id,
      gate: "copy",
      userId: ids.designer,
    });
    expect(designerDiff.firstReview).toBe(true);
    expect(designerDiff.diffs).toHaveLength(0);
  });

  it("voids the details sign-off on the way back to the details", async () => {
    await actAs("retention");
    const form = new FormData();
    form.set("name", "Back Test");
    form.set("workstreamId", ids.workstream);
    const created = await m.campaigns.createCampaign(form);
    if (!created.ok) throw new Error(created.error);
    const third = (await m.campaigns.listCampaigns()).find((c) => c.name === "Back Test")!;
    await asLegacyCampaign(m.db, m.schema, third.id);
    const { briefPayload } = await import("@/lib/schemas/brief");
    const second = (await m.campaigns.listCampaigns()).find((c) => c.name === "Void Test")!;
    await m.campaigns.saveBrief(third.id, briefPayload.parse(await m.copy.currentBrief(second.id)));

    await m.campaigns.moveCampaign(third.id, "VISUALS");
    await m.campaigns.moveCampaign(third.id, "DETAILS");
    expect((await m.campaigns.getCampaign(third.id))?.status).toBe("DETAILS");
    const brief = (await m.campaigns.approvalsForCampaign(third.id)).filter((a) => a.gate === "brief");
    expect(brief).toHaveLength(1);
    expect(brief[0].voidedAt).not.toBeNull();
  });

  it("locks a field once a human has edited it", async () => {
    const all = await m.campaigns.listCampaigns();
    const second = all.find((c) => c.name === "Void Test")!;
    const [item] = await m.copy.itemsForCampaign(second.id);
    const versions = await m.copy.versionHistory(item.id);
    const latest = versions[0];

    const payload = latest.payload as { channel: string; header: { locked: boolean; source: string } };
    expect(payload.header.locked).toBe(true);
    expect(payload.header.source).toBe("human");
  });
});

function goodCopy(over: { offerLine?: string; header?: string } = {}) {
  return {
    channel: "email",
    subjectOptions: [field("A clear and honest subject line")],
    subjectChosen: 0,
    preheader: field("A pre-header that is comfortably long enough to pass"),
    header: field(over.header ?? "Family safety for $0.99/month"),
    body: {
      opening: field(
        "You already trust us with your privacy, and this is the natural next step for the people you care about most.",
      ),
      paragraphs: [
        field(
          "It works quietly in the background, sharing only what everyone has agreed to share, and nothing at all beyond that.",
        ),
        field(
          "No constant tracking and no awkward conversations about being followed around, just the right information at the right moment.",
        ),
      ],
      bullets: [],
      offerLine: field(
        over.offerLine ??
          "Use the code NORDVIP at checkout and get it for just $0.99/month ($11.88 in total, VAT may apply).",
      ),
      closing: field("A short closing line to round the message off."),
      signature: field("Stay safe!\nThe NordVPN team"),
    },
    cta: { label: field("Try it now"), urlRef: "url_primary" },
    disclaimerId: "disc-test-v1",
    copyOnVisual: field("Safety without surveillance"),
  };
}
