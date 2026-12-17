import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { beforeAll, describe, expect, it, vi } from "vitest";

/**
 * A send whose deal has DP wording has a Main and a DP email, but one push,
 * modal, content card and banner. Those take their copy from the Main email,
 * whichever of the two was saved last: the DP line carries no price, and a
 * banner quoting it would ship without anyone noticing.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-app-copy-main-"));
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
  variantKey: typeof import("@/lib/schemas/variant-key");
};
let m: Mods;
let id: string;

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
    variantKey: await import("@/lib/schemas/variant-key"),
  };
  await signInAs("retention@nordsec.com");
  id = (await m.campaigns.listCampaigns()).find((c) => c.status === "DETAILS")!.id;

  const spec = (await m.copy.currentSpec(id))!;
  await m.campaigns.saveDetails(id, {
    ...spec.details,
    channels: ["email", "push", "modal", "slide_up", "content_card", "ucp_banner"],
  });
  await m.campaigns.moveCampaign(id, "VISUALS");
  await m.campaigns.saveVisuals(id, {
    visuals: {
      ...spec.visuals,
      email: { requirement: { choice: "standard_size", other: "" }, description: "", references: [] },
      modal: { requirement: { choice: "standard", other: "" }, description: "", references: [] },
      content_card: { requirement: { choice: "image_only", other: "" }, iconUrl: "", references: [] },
    },
    translationWrapper: false,
  });
  await m.campaigns.moveCampaign(id, "PREVIEW");
  await m.copy.createContentItems(id);
  await m.campaigns.moveCampaign(id, "COPY_REVIEW");
  await signInAs("copy@nordsec.com");
}, 180_000);

const write = async (variant: "main" | "dp", words: string) => {
  const email = (await items()).find(
    (i) =>
      i.touchpointKey === "main" &&
      i.channel === "email" &&
      (m.variantKey.decodeVariantKey(i.variantKey).pricing === "dp") === (variant === "dp"),
  )!;
  const payload = m.blank.blankPayload("email");
  if (payload.channel !== "email") throw new Error("expected an email payload");
  payload.subjectOptions = [{ ...payload.header, text: `${words} subject` }];
  payload.header.text = `${words} header`;
  payload.preheader.text = `${words} pre-header`;
  payload.body.offerLine.text = `${words} offer`;
  payload.cta.label.text = `${words} button`;
  return m.copy.saveCopyVersion({ contentItemId: email.id, payload });
};

const appCopy = async () => {
  const out: Record<string, string[]> = {};
  for (const item of (await items()).filter((i) => i.touchpointKey === "main" && i.channel !== "email")) {
    const payload = item.version?.payload;
    if (!payload) continue;
    out[item.channel] = [];
    for (const value of Object.values(payload))
      if (value && typeof value === "object" && "text" in value) out[item.channel].push(String(value.text));
  }
  return out;
};

describe("app messages on a send with Main and DP emails", () => {
  it("take their copy from the Main email when the DP email is saved last", async () => {
    await write("main", "Main");
    const afterMain = await appCopy();
    expect(Object.keys(afterMain).sort()).toEqual(["content_card", "modal", "push", "ucp_banner"]);

    await write("dp", "DP");
    const afterDp = await appCopy();
    for (const [channel, texts] of Object.entries(afterDp))
      expect(texts.filter((t) => t.startsWith("DP")), channel).toEqual([]);
    expect(afterDp).toEqual(afterMain);
  });
});
