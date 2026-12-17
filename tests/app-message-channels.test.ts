import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { savedGaps } from "./saved-gaps";
import { beforeAll, describe, expect, it, vi } from "vitest";

/**
 * A mind-map campaign that ticks the app-message channels beside Email: every
 * send gets a push, a modal, a slide-up and a content card to write, review and
 * approve, where it used to get the email alone. Runs on the demo seed's
 * campaign at Campaign details, through the app's own actions.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-app-messages-"));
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
  blank: typeof import("@/lib/schemas/blank");
};
let m: Mods;
let id: string;

const APP_CHANNELS = ["push", "modal", "slide_up", "content_card"] as const;

const signInAs = async (email: string) => {
  cookieJar = new Map();
  expect(await m.auth.signIn(email, "demo1234")).not.toBeNull();
};
const items = () => m.copy.itemsForCampaign(id);

beforeAll(async () => {
  run("migrate.ts");
  run("seed.ts");
  run("seed-demo.ts");
  m = {
    auth: await import("@/server/auth"),
    campaigns: await import("@/server/actions/campaigns"),
    copy: await import("@/server/actions/copy"),
    blank: await import("@/lib/schemas/blank"),
  };
  await signInAs("retention@nordsec.com");
  id = (await m.campaigns.listCampaigns()).find((c) => c.status === "DETAILS")!.id;
}, 180_000);

describe("app-message channels on a mind-map campaign", () => {
  it("gives every send a cell for each ticked channel, beside its emails", async () => {
    const spec = (await m.copy.currentSpec(id))!;
    expect(spec.details.channels).toEqual(["email"]);

    const gaps = savedGaps(await m.campaigns.saveDetails(id, {
      ...spec.details,
      channels: ["email", ...APP_CHANNELS, "ucp_banner"],
    }));
    expect(gaps).toEqual([]);

    await m.campaigns.moveCampaign(id, "VISUALS");
    const visuals = await m.campaigns.saveVisuals(id, {
      visuals: {
        ...spec.visuals,
        email: { requirement: { choice: "standard_size", other: "" }, description: "", references: [] },
        modal: { requirement: { choice: "standard", other: "" }, description: "", references: [] },
        content_card: { requirement: { choice: "image_only", other: "" }, iconUrl: "", references: [] },
      },
      translationWrapper: false,
    });
    expect(visuals.gaps).toEqual([]);
    await m.campaigns.moveCampaign(id, "PREVIEW");
    await m.copy.createContentItems(id);

    const all = await items();
    const sends = [...new Set(all.map((i) => i.touchpointKey))];
    expect(sends.sort()).toEqual(["main", "reminder_1", "reminder_2"]);
    for (const send of sends) {
      const here = all.filter((i) => i.touchpointKey === send);
      // The deal has DP wording, so the email is written twice; the short
      // channels are written once per send.
      expect(here.filter((i) => i.channel === "email")).toHaveLength(2);
      for (const channel of [...APP_CHANNELS, "ucp_banner"])
        expect(here.filter((i) => i.channel === channel), `${send} ${channel}`).toHaveLength(1);
    }
    expect(all).toHaveLength(21);
  });

  it("lets the copywriter write and approve a push by hand", async () => {
    await m.campaigns.moveCampaign(id, "COPY_REVIEW");
    await signInAs("copy@nordsec.com");
    const push = (await items()).find((i) => i.touchpointKey === "main" && i.channel === "push")!;
    const payload = m.blank.blankPayload("push");
    if (payload.channel !== "push") throw new Error("expected a push payload");
    payload.title.text = "Your plan ends soon";
    payload.body.text = "Stay protected with a 2-year Complete plan.";

    const saved = await m.copy.saveCopyVersion({ contentItemId: push.id, payload });
    expect(saved.versionNo).toBe(1);
    expect(saved.findings.filter((f) => f.level === "fail")).toEqual([]);

    await m.copy.setItemStatus(push.id, "approved");
    const after = (await items()).find((i) => i.id === push.id)!;
    expect(after.status).toBe("approved");
    expect(after.currentVersionId).not.toBeNull();
  });

  it("starts the other channels from an email written by hand, and keeps what was written", async () => {
    const write = async (send: string) => {
      const email = (await items()).find(
        (i) => i.touchpointKey === send && i.channel === "email" && !i.variantKey.includes("pricing=dp"),
      )!;
      const payload = m.blank.blankPayload("email");
      if (payload.channel !== "email") throw new Error("expected an email payload");
      payload.subjectOptions = [{ ...payload.header, text: "Before you go" }];
      payload.header.text = "A reason to stay";
      payload.preheader.text = "Everything you use, plus more.";
      payload.cta.label.text = "See the plan";
      return m.copy.saveCopyVersion({ contentItemId: email.id, payload });
    };

    const saved = await write("reminder_1");
    expect(new Set(saved.rederived.map((r) => r.block))).toEqual(new Set(["push", "modal", "content_card", "ucp_banner"]));
    const here = (await items()).filter((i) => i.touchpointKey === "reminder_1" && i.channel !== "email");
    // The slide-up has no source in the email, so it stays for the copywriter to write.
    expect(here.filter((i) => !i.currentVersionId).map((i) => i.channel)).toEqual(["slide_up"]);
    const banner = here.find((i) => i.channel === "ucp_banner")!.version!.payload;
    expect(banner.channel === "ucp_banner" && [banner.title.text, banner.body.text]).toEqual([
      "A reason to stay",
      "Everything you use, plus more.",
    ]);
    const push = here.find((i) => i.channel === "push")!.version!.payload;
    expect(push.channel === "push" && push.title).toMatchObject({ text: "Before you go", source: "derived" });

    // The push the copywriter wrote for Main is theirs: its email does not overwrite it.
    await write("main");
    const mine = (await items()).find((i) => i.touchpointKey === "main" && i.channel === "push")!.version!.payload;
    expect(mine.channel === "push" && mine.title.text).toBe("Your plan ends soon");
  });

  it("asks before unticking a channel once copy is written under it", async () => {
    await signInAs("retention@nordsec.com");
    await m.campaigns.moveCampaign(id, "DETAILS");
    const spec = (await m.copy.currentSpec(id))!;
    const unticked = await m.campaigns.saveDetails(id, {
      ...spec.details,
      channels: spec.details.channels.filter((c) => c !== "push"),
    });
    expect(unticked.status).toBe("needs_confirmation");
    expect((await m.copy.currentSpec(id))?.details.channels).toEqual(spec.details.channels);
    // A channel nobody has written for can still go.
    const gaps = savedGaps(await m.campaigns.saveDetails(id, {
      ...spec.details,
      channels: spec.details.channels.filter((c) => c !== "slide_up"),
    }));
    expect(gaps).toEqual([]);
  });
});
