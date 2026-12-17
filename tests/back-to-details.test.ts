import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { savedGaps } from "./saved-gaps";
import { beforeAll, describe, expect, it, vi } from "vitest";

/**
 * The walkthrough that lost a hero: a campaign at Output whose template has to
 * change. The requester takes it back to the details, changes the template,
 * and walks it forward again; the copy stays, the copywriter approves it
 * again, and the emails render with the new template. Runs on the demo seed's
 * Output campaign, through the app's own actions.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-back-to-details-"));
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
  auth: typeof import("@/server/auth");
  campaigns: typeof import("@/server/actions/campaigns");
  copy: typeof import("@/server/actions/copy");
  render: typeof import("@/server/actions/render");
};
let m: Mods;
let id: string;
let itemCount: number;

const HERO_ALT = "A phone blocking a call from an unknown number";

const signInAs = async (email: string) => {
  cookieJar = new Map();
  expect(await m.auth.signIn(email, "demo1234")).not.toBeNull();
};

const status = async () => (await m.campaigns.getCampaign(id))!.status;
const liveSignOffs = async () =>
  (await m.campaigns.approvalsForCampaign(id)).filter((a) => !a.voidedAt).map((a) => a.gate).sort();
const items = () => m.copy.itemsForCampaign(id);

async function withTemplate(text: "plain" | "bullets", image: "none" | "standard") {
  const spec = (await m.copy.currentSpec(id))!;
  return { ...spec.details, emailTemplate: { ...spec.details.emailTemplate, text, image } };
}

/** Details signed off again, then Visuals, Preview, Copywriter review, and the copywriter's sign-off. */
async function walkBackToOutput() {
  await m.campaigns.moveCampaign(id, "VISUALS");
  await m.campaigns.moveCampaign(id, "PREVIEW");
  await m.campaigns.moveCampaign(id, "COPY_REVIEW");
  await signInAs("copy@nordsec.com");
  await m.campaigns.moveCampaign(id, "OUTPUT", "Checked against the new template.");
  await signInAs("retention@nordsec.com");
}

/** The HTML of the emails one assembly writes. */
async function assemble(): Promise<string[]> {
  const { renders } = await import("@/server/db/schema");
  const { eq } = await import("drizzle-orm");
  const before = new Set(
    (await m.db.select({ id: renders.id }).from(renders).where(eq(renders.campaignId, id))).map((r) => r.id),
  );
  await m.render.assembleCampaign(id);
  const after = await m.db.select().from(renders).where(eq(renders.campaignId, id));
  return after.filter((r) => !before.has(r.id)).map((r) => r.html);
}

beforeAll(async () => {
  run("migrate.ts");
  run("seed.ts");
  run("seed-demo.ts");
  m = {
    db: (await import("@/server/db")).db,
    auth: await import("@/server/auth"),
    campaigns: await import("@/server/actions/campaigns"),
    copy: await import("@/server/actions/copy"),
    render: await import("@/server/actions/render"),
  };
  await signInAs("retention@nordsec.com");
  id = (await m.campaigns.listCampaigns()).find((c) => c.name === "Renewal_EarlyRenewal-26Q4_LT")!.id;
  itemCount = (await items()).length;
}, 180_000);

describe("back to the details from Output", () => {
  it("is refused to the copywriter", async () => {
    await signInAs("copy@nordsec.com");
    await expect(m.campaigns.moveCampaign(id, "DETAILS")).rejects.toThrow(/cannot move this campaign/);
    expect(await status()).toBe("OUTPUT");
    await signInAs("retention@nordsec.com");
  });

  it("opens the details, voids both sign-offs, and keeps the copy with its approvals reopened", async () => {
    expect(await liveSignOffs()).toEqual(["brief", "copy"]);
    const before = await items();
    expect(before.every((i) => i.status === "approved")).toBe(true);

    await m.campaigns.moveCampaign(id, "DETAILS");

    expect(await status()).toBe("DETAILS");
    expect(await liveSignOffs()).toEqual([]);
    const after = await items();
    expect(after).toHaveLength(itemCount);
    expect(after.map((i) => i.currentVersionId).sort()).toEqual(before.map((i) => i.currentVersionId).sort());
    expect(after.every((i) => i.status === "in_review")).toBe(true);
  });

  it("asks before a details change that would remove cells with copy, and saves nothing", async () => {
    const spec = (await m.copy.currentSpec(id))!;
    const shorter = { ...spec.details, offerDuration: { choice: "three_days", other: "" } };
    expect((await m.campaigns.saveDetails(id, shorter)).status).toBe("needs_confirmation");
    expect(await m.copy.currentSpec(id)).toEqual(spec);
  });

  it("asks before unticking Email while its copy exists, and saves nothing", async () => {
    const spec = (await m.copy.currentSpec(id))!;
    expect((await m.campaigns.saveDetails(id, { ...spec.details, channels: ["push"] })).status).toBe(
      "needs_confirmation",
    );
    expect(await m.copy.currentSpec(id)).toEqual(spec);
  });

  it("takes a template change and walks forward on the same items", async () => {
    await m.campaigns.saveDetails(id, await withTemplate("bullets", "none"));
    expect((await m.copy.currentBrief(id))?.templateKey).toBe("bullets+none");

    await m.campaigns.moveCampaign(id, "VISUALS");
    await m.campaigns.moveCampaign(id, "PREVIEW");
    expect(await items()).toHaveLength(itemCount);
    await m.campaigns.moveCampaign(id, "COPY_REVIEW");
  });

  it("approves every item in the copywriter's one sign-off click", async () => {
    await signInAs("copy@nordsec.com");
    expect((await items()).some((i) => i.status !== "approved")).toBe(true);
    await m.campaigns.moveCampaign(id, "OUTPUT");
    expect((await items()).every((i) => i.status === "approved")).toBe(true);
    expect(await status()).toBe("OUTPUT");
    expect(await liveSignOffs()).toEqual(["brief", "copy"]);
    await signInAs("retention@nordsec.com");
  });

  it("asks for a new assembly after a template change, and renders the approved hero only with Standard with image", async () => {
    expect((await m.render.rendersForCampaign(id)).some((r) => r.current)).toBe(false);
    const withBullets = await assemble();
    expect(withBullets.length).toBeGreaterThan(0);
    expect(withBullets.some((html) => html.includes(HERO_ALT))).toBe(false);

    await m.campaigns.moveCampaign(id, "DETAILS");
    await m.campaigns.saveDetails(id, await withTemplate("plain", "standard"));
    await walkBackToOutput();
    expect(await items()).toHaveLength(itemCount);

    expect((await m.render.rendersForCampaign(id)).some((r) => r.current)).toBe(false);
    const withImage = await assemble();
    expect(withImage.length).toBe(withBullets.length);
    expect(withImage.every((html) => html.includes(HERO_ALT))).toBe(true);
    expect((await m.render.rendersForCampaign(id)).every((r) => r.current)).toBe(true);
  });
});

describe("a coupon added from a guardrail finding at Output", () => {
  it("voids the copy sign-off along with the details one, as the button back does", async () => {
    expect(await status()).toBe("OUTPUT");
    expect(await liveSignOffs()).toEqual(["brief", "copy"]);

    expect(await m.campaigns.addQuotableFact({ campaignId: id, value: "SAVE2024" })).toMatchObject({ ok: true, revertedToDetails: true });
    expect(await status()).toBe("DETAILS");
    expect(await liveSignOffs()).toEqual([]);
    expect((await items()).every((i) => i.status === "in_review")).toBe(true);
  });
});

describe("a campaign with no email ticked", () => {
  const NOTHING_BUILT = "Every other channel is written from the email of its send; this campaign has no Email ticked.";
  let pushOnly: string;

  beforeAll(async () => {
    await signInAs("retention@nordsec.com");
    pushOnly = (await m.campaigns.listCampaigns()).find((c) => c.status === "DETAILS" && c.id !== id)!.id;
    const spec = (await m.copy.currentSpec(pushOnly))!;
    await m.campaigns.saveDetails(pushOnly, { ...spec.details, channels: ["push"] });
  });

  it("reaches Preview with no copy cells", async () => {
    await m.campaigns.moveCampaign(pushOnly, "VISUALS");
    await m.campaigns.moveCampaign(pushOnly, "PREVIEW");
    expect(await m.copy.itemsForCampaign(pushOnly)).toHaveLength(0);
  });

  it("says why it cannot go to the copywriter or be assembled", async () => {
    await expect(m.campaigns.moveCampaign(pushOnly, "COPY_REVIEW")).rejects.toThrow(NOTHING_BUILT);
    await expect(m.render.assembleCampaign(pushOnly)).rejects.toThrow(NOTHING_BUILT);
  });
});

describe("an email with no copy", () => {
  it("cannot be approved, and holds the copy sign-off by name even when marked approved", async () => {
    const { contentItems } = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const cid = (await m.campaigns.listCampaigns()).find((c) => c.name === "Renewal_Upgrade-Complete_LT")!.id;
    const [kept, emptied] = (await m.copy.itemsForCampaign(cid)).filter((i) => i.version);
    const versionId = emptied.currentVersionId;
    await m.db.update(contentItems).set({ currentVersionId: null, status: "draft" }).where(eq(contentItems.id, emptied.id));

    await signInAs("copy@nordsec.com");
    await expect(m.copy.setItemStatus(emptied.id, "approved")).rejects.toThrow(/^Write the copy before approving: \S.* has no copy yet\.$/);
    await expect(m.copy.setItemStatuses([kept.id, emptied.id], "approved")).rejects.toThrow(/has no copy yet/);

    // Data from before this fix may already hold an approved empty item.
    await m.db.update(contentItems).set({ status: "approved" }).where(eq(contentItems.id, emptied.id));
    await m.copy.setItemStatus(kept.id, "approved");
    await expect(m.campaigns.moveCampaign(cid, "OUTPUT")).rejects.toThrow(/^Fix these first: \S[^;]* has no copy yet\.$/);

    await m.db.update(contentItems).set({ currentVersionId: versionId }).where(eq(contentItems.id, emptied.id));
    await signInAs("retention@nordsec.com");
  });
});

describe("a CTA URL changed on the details", () => {
  it("is flagged on the details when it is not a full https address, and re-checks the written copy when fixed", async () => {
    await signInAs("retention@nordsec.com");
    const cid = (await m.campaigns.listCampaigns()).find((c) => c.name === "Renewal_Upgrade-Complete_LT")!.id;
    const written = async () => (await m.copy.itemsForCampaign(cid)).filter((i) => i.version);
    const ctaFailures = async () =>
      (await written()).filter((i) => (i.version!.lint ?? []).some((f) => f.rule === "url_ref_unknown")).length;
    expect((await written()).length).toBeGreaterThan(0);
    expect(await ctaFailures()).toBe(0);

    await m.campaigns.moveCampaign(cid, "DETAILS");
    const details = (await m.copy.currentSpec(cid))!.details;

    const bare = savedGaps(await m.campaigns.saveDetails(cid, { ...details, ctaUrl: "www.nordaccount.com?" }));
    expect(bare).toContainEqual({
      path: "details.ctaUrl",
      message: "CTA URL must be a full address starting with https://, for example https://my.nordaccount.com/plans/?force_login=true",
    });
    // The copy is re-checked against the brief that dropped the address.
    expect(await ctaFailures()).toBe((await written()).length);

    const full = savedGaps(await m.campaigns.saveDetails(cid, { ...details, ctaUrl: "https://www.nordaccount.com/?" }));
    expect(full.filter((g) => g.path === "details.ctaUrl")).toEqual([]);
    // Fixed on the details, cleared on every item, without saving the copy again.
    expect(await ctaFailures()).toBe(0);
  });
});
