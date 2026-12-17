import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { load } from "cheerio";
import { beforeAll, describe, expect, it, vi } from "vitest";

/**
 * A move held by blocking guardrail findings. The team's report: the banner
 * said two items failed but named one, and "The CTA points at url_primary"
 * did not say where to fix it. Runs the details-step demo campaign with no
 * CTA URL to Preview through the app's own actions, so every email fails.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-blocked-move-"));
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
  demo: typeof import("@/server/db/demo/campaigns");
};
let m: Mods;
let id: string;

const signInAs = async (email: string, password = "[REDACTED]") => {
  cookieJar = new Map();
  expect(await m.auth.signIn(email, password)).not.toBeNull();
};

beforeAll(async () => {
  run("migrate.ts");
  run("seed.ts");
  run("seed-demo.ts");
  m = {
    auth: await import("@/server/auth"),
    campaigns: await import("@/server/actions/campaigns"),
    copy: await import("@/server/actions/copy"),
    demo: await import("@/server/db/demo/campaigns"),
  };
  await signInAs("retention@nordsec.com");
  id = (await m.campaigns.listCampaigns()).find((c) => c.status === "DETAILS")!.id;
  const spec = (await m.copy.currentSpec(id))!;
  await m.campaigns.saveDetails(id, { ...spec.details, ctaUrl: "" });
  await m.campaigns.moveCampaign(id, "VISUALS");
  const demo = m.demo.DEMO_CAMPAIGNS[0];
  await m.campaigns.saveVisuals(id, { visuals: { email: { ...demo.emailVisual, references: [] } } });
  await m.campaigns.moveCampaign(id, "PREVIEW");

  // The AI is off here, so the copy is typed in by hand.
  await signInAs("admin@nordsec.com", "changeme-now");
  const text = m.demo.DEMO_CAMPAIGNS[0].copy.main.main;
  for (const item of (await m.copy.itemsForCampaign(id)).filter((i) => i.channel === "email"))
    await m.copy.saveCopyVersion({ contentItemId: item.id, payload: m.demo.emailPayload(text), changeSummary: "Draft" });
  await signInAs("retention@nordsec.com");
}, 180_000);

describe("sending to the copywriter with every email blocked", () => {
  it("lists every blocking item, and its banner links each one to the item at step 3", async () => {
    const emails = (await m.copy.itemsForCampaign(id)).filter((i) => i.channel === "email");
    expect(emails.length).toBeGreaterThan(4);

    const result = await m.campaigns.tryMoveCampaign(id, "COPY_REVIEW");
    if (result.ok) throw new Error("the move should be refused");
    expect(result.blockers.map((b) => b.itemId).sort()).toEqual(emails.map((e) => e.id).sort());

    const { MoveRefusal } = await import("@/components/move-refusal");
    const $ = load(renderToStaticMarkup(createElement(MoveRefusal, { campaignId: id, step: "PREVIEW", refusal: result })));
    const links = $("[role=alert] [role=listitem] a");
    expect(links.map((_, a) => $(a).attr("href")).get().sort()).toEqual(
      emails.map((e) => `/campaigns/${id}/copy?item=${e.id}`).sort(),
    );
    for (const b of result.blockers) {
      const row = links.filter((_, a) => $(a).attr("href")!.endsWith(b.itemId)).parent().text();
      expect(row).toContain(`Step 3 · Preview › ${b.label}`);
    }
    expect(new Set(result.blockers.map((b) => b.label)).size).toBe(emails.length);
  });

  it("says the CTA link is missing because CTA URL on Campaign details is empty", async () => {
    const result = await m.campaigns.tryMoveCampaign(id, "COPY_REVIEW");
    if (result.ok) throw new Error("the move should be refused");
    for (const b of result.blockers)
      expect(b.problems).toContain(
        "The button has no link: the CTA URL on Campaign details (step 1) is empty. Fill in CTA URL there and save; this clears on its own.",
      );
  });
});
