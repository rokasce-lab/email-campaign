import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { beforeAll, describe, expect, it, vi } from "vitest";
import JSZip from "jszip";

/**
 * `npm run seed:demo` as someone running it locally: a fresh database, the
 * admin seed, then the demo seed twice. Everything after that reads the result
 * through the app's own actions and the export route, signed in as a demo user.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-seed-demo-"));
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
  auth: typeof import("@/server/auth");
  campaigns: typeof import("@/server/actions/campaigns");
  copy: typeof import("@/server/actions/copy");
  comments: typeof import("@/server/actions/comments");
  render: typeof import("@/server/actions/render");
  exportRoute: typeof import("@/app/campaigns/[id]/export/route");
  rules: typeof import("@/lib/spec/rules");
};
let m: Mods;
let secondRun = "";
let complete: { id: string; name: string; status: string };
let everyChannel: { id: string; name: string; status: string };
let atReview: { id: string; name: string; status: string };
let toWalk: { id: string; name: string; status: string };
let withIcons: { id: string; name: string; status: string };

beforeAll(async () => {
  run("migrate.ts");
  run("seed.ts");
  run("seed-demo.ts");
  secondRun = run("seed-demo.ts");

  m = {
    auth: await import("@/server/auth"),
    campaigns: await import("@/server/actions/campaigns"),
    copy: await import("@/server/actions/copy"),
    comments: await import("@/server/actions/comments"),
    render: await import("@/server/actions/render"),
    exportRoute: await import("@/app/campaigns/[id]/export/route"),
    rules: await import("@/lib/spec/rules"),
  };
  expect(await m.auth.signIn("retention@nordsec.com", "demo1234")).not.toBeNull();

  const all = await m.campaigns.listCampaigns();
  complete = all.find((c) => c.name === "Renewal_EarlyRenewal-26Q4_LT")!;
  everyChannel = all.find((c) => c.name === "V-Renewal-AllChannels-26Q4-December-2y81.36")!;
  atReview = all.find((c) => c.status === "COPY_REVIEW")!;
  toWalk = all.find((c) => c.status === "DETAILS")!;
  withIcons = all.find((c) => c.name === "V-Upgrade-Complete-26Q4-December-2y98.16")!;
}, 180_000);

const liveSignOffs = async (id: string) =>
  (await m.campaigns.approvalsForCampaign(id)).filter((a) => !a.voidedAt).map((a) => a.gate).sort();

describe("seed:demo", () => {
  it("leaves exactly five campaigns after running twice: three at Output, one at Copywriter review, one at Campaign details", async () => {
    const all = await m.campaigns.listCampaigns();
    expect(all.map((c) => c.status).sort()).toEqual(["COPY_REVIEW", "DETAILS", "OUTPUT", "OUTPUT", "OUTPUT"]);
    expect(secondRun).toMatch(/already exists/);
  });

  it("names every campaign by the naming rule", () => {
    for (const c of [complete, everyChannel, atReview, toWalk, withIcons]) expect(m.rules.checkCampaignName(c.name, null)).toEqual([]);
  });

  describe("the campaign to walk through by hand", () => {
    it("has complete details, ready to sign off, and nothing after step 1", async () => {
      const spec = await m.copy.currentSpec(toWalk.id);
      expect(spec && m.rules.detailsGaps(spec, null, "nordvpn")).toEqual([]);
      expect(spec?.details.ctaUrl).toContain("?");
      expect(await liveSignOffs(toWalk.id)).toEqual([]);
      expect(await m.copy.itemsForCampaign(toWalk.id)).toHaveLength(0);
    });
  });

  describe("the campaign on the Icons template", () => {
    it("pairs an approved icon from the team's set with each bullet and assembles both sends", async () => {
      const renders = (await m.render.rendersForCampaign(withIcons.id)).filter((r) => r.channel === "email" && r.current);
      expect(renders).toHaveLength(2);
      for (const r of renders) {
        expect(r.html.match(/email-icon-malware-protection|icon-scam-checker|email-icon-dark-web-monitor/g)?.length ?? 0).toBeGreaterThanOrEqual(3);
        expect(r.html.indexOf("malware-protection")).toBeLessThan(r.html.indexOf("scam-checker"));
      }
    });
  });

  describe("the campaign on every channel", () => {
    it("has an email twice and five app messages for each of its three sends, all written and approved", async () => {
      const items = await m.copy.itemsForCampaign(everyChannel.id);
      expect(items).toHaveLength(21);
      expect(items.every((i) => i.status === "approved" && i.version)).toBe(true);
      for (const send of ["main", "reminder_1", "reminder_2"])
        expect(items.filter((i) => i.touchpointKey === send).map((i) => i.channel).sort()).toEqual([
          "content_card",
          "email",
          "email",
          "modal",
          "push",
          "slide_up",
          "ucp_banner",
        ]);
    });

    it("starts each app message from the priced email, with the line the email cannot supply written in", async () => {
      const items = (await m.copy.itemsForCampaign(everyChannel.id)).filter((i) => i.touchpointKey === "main");
      const payload = (channel: string) => items.find((i) => i.channel === channel)!.version!.payload;
      const push = payload("push");
      expect(push.channel === "push" && push.title.text).toBe("Renew early and save — limited-time deal");
      const modal = payload("modal");
      expect(modal.channel === "modal" && [modal.offerLine.text, modal.bodyParagraphs[0].text]).toEqual([
        "Get the 2-year Basic plan at a special price — starting at $3.39/month ($81.36 in total)!",
        "Renew early and keep your protection for two more years.",
      ]);
      const slideUp = payload("slide_up");
      expect(slideUp.channel === "slide_up" && slideUp.body.text).toBe("Renew early and keep your protection for two more years.");
    });

    it("is signed off and assembled, one email per send", async () => {
      expect(await liveSignOffs(everyChannel.id)).toEqual(["brief", "copy"]);
      const renders = (await m.render.rendersForCampaign(everyChannel.id)).filter((r) => r.channel === "email" && r.current);
      expect(renders).toHaveLength(3);
    });
  });

  describe("the complete campaign", () => {
    it("was written through the mind-map form, for email, with translation tags on", async () => {
      const spec = await m.copy.currentSpec(complete.id);
      expect(spec?.details.channels).toEqual(["email"]);
      expect(spec?.translationWrapper).toBe(true);
      expect(spec?.visuals.email?.references).toHaveLength(1);
    });

    it("has Main, Reminder 1 and Reminder 2, each priced and DP, all approved with no blocking guardrail", async () => {
      const items = await m.copy.itemsForCampaign(complete.id);
      expect(items.map((i) => `${i.touchpointKey} ${i.variantKey}`).sort()).toEqual([
        "main pricing=dp",
        "main pricing=main",
        "reminder_1 pricing=dp",
        "reminder_1 pricing=main",
        "reminder_2 pricing=dp",
        "reminder_2 pricing=main",
      ]);
      expect(items.every((i) => i.status === "approved" && i.version)).toBe(true);
      const versions = await m.copy.versionsForCampaign(complete.id);
      expect(versions.reduce((n, v) => n + v.lintFails, 0)).toBe(0);
    });

    it("carries a live details sign-off and a live copy sign-off", async () => {
      expect(await liveSignOffs(complete.id)).toEqual(["brief", "copy"]);
    });

    it("has a current render per send and exports the HTML and the inbox test sheet", async () => {
      const renders = await m.render.rendersForCampaign(complete.id);
      expect(renders).toHaveLength(3);
      expect(renders.every((r) => r.current && r.status === "validated")).toBe(true);

      const res = await m.exportRoute.GET(new Request("http://localhost/export"), {
        params: Promise.resolve({ id: complete.id }),
      });
      expect(res.status).toBe(200);
      const zip = await JSZip.loadAsync(await res.arrayBuffer());
      const files = Object.keys(zip.files);
      expect(files.filter((f) => /^templates\/.+\.html$/.test(f))).toHaveLength(3);
      expect(files).toContain("inbox-test.csv");

      const spec = (await m.copy.currentSpec(complete.id))!;
      const { contentBlock } = spec.details;
      for (const file of files.filter((f) => /^templates\/.+\.html$/.test(f))) {
        const html = await zip.file(file)!.async("string");
        expect(html.split(`{{content_blocks.\${${contentBlock.footer}}}}`), file).toHaveLength(2);
        // No real offer-duration block is known, so the demo names none and the email includes none.
        expect(contentBlock.offerDuration).toBe("");
        expect(html, file).not.toContain("{{content_blocks.${}}}");
        expect(html, file).not.toContain("V-footer-billings-note-v2_LOC");
      }

      const manifest = JSON.parse(await zip.file("manifest.json")!.async("string"));
      expect(manifest.jiraKey).toBe(spec.details.jiraKey);
      expect(spec.details.jiraKey).toMatch(/^[A-Z]+-\d+$/);
      expect(await zip.file("README.txt")!.async("string")).toContain(`Jira: ${spec.details.jiraKey}`);
    });
  });

  describe("the campaign at copywriter review", () => {
    it("has a draft for Main and Reminder, none approved yet", async () => {
      const items = await m.copy.itemsForCampaign(atReview.id);
      expect(items.map((i) => i.touchpointKey).sort()).toEqual(["main", "reminder"]);
      expect(items.every((i) => i.version && i.status !== "approved")).toBe(true);
    });

    it("has one open comment from the requester and only the details signed off", async () => {
      const open = (await m.comments.commentsForCampaign(atReview.id)).filter((c) => !c.resolvedAt);
      expect(open).toHaveLength(1);
      expect(open[0].authorName).toBe("Rita Retention");
      expect(await liveSignOffs(atReview.id)).toEqual(["brief"]);
    });
  });
});

describe("an Other email template", () => {
  it("is named in the export's README and manifest for the email developer", async () => {
    const { eq } = await import("drizzle-orm");
    const { db } = await import("@/server/db");
    const { briefs, briefVersions } = await import("@/server/db/schema");
    const brief = (await db.query.briefs.findFirst({ where: eq(briefs.campaignId, everyChannel.id) }))!;
    const version = (await db.query.briefVersions.findFirst({ where: eq(briefVersions.id, brief.currentVersionId!) }))!;
    const spec = version.spec as NonNullable<typeof version.spec>;
    spec.details.emailTemplate = { ...spec.details.emailTemplate, text: "", image: "", otherTemplate: "Two columns with a product shot" };
    await db.update(briefVersions).set({ spec }).where(eq(briefVersions.id, version.id));

    const stale = await m.exportRoute.GET(new Request("http://localhost/export"), {
      params: Promise.resolve({ id: everyChannel.id }),
    });
    expect(stale.status).toBe(409);

    const assembled = await m.render.assembleCampaign(everyChannel.id);
    expect(assembled.failed).toBe(0);
    const res = await m.exportRoute.GET(new Request("http://localhost/export"), {
      params: Promise.resolve({ id: everyChannel.id }),
    });
    expect(res.status).toBe(200);
    const zip = await JSZip.loadAsync(await res.arrayBuffer());
    expect(await zip.file("README.txt")!.async("string")).toContain("OTHER EMAIL TEMPLATE");
    expect(await zip.file("README.txt")!.async("string")).toContain("Two columns with a product shot");
    expect(JSON.parse(await zip.file("manifest.json")!.async("string")).emailTemplate).toMatchObject({
      kind: "other",
      description: "Two columns with a product shot",
    });
  });
});
