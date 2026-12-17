import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { animatedGif, frameCount } from "./gif-fixture";

/**
 * Uploading a campaign's emails to Braze, through the app's own action, on the
 * demo seed's Output campaign, against a fake Braze that keeps templates in
 * memory. No network: fetch is replaced, and the real key from .env.local is
 * swapped for a test one.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-braze-upload-"));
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
  render: typeof import("@/server/actions/render");
  braze: typeof import("@/server/actions/braze");
  upload: typeof import("@/server/braze/upload");
  assets: typeof import("@/server/actions/assets");
  blocks: typeof import("@/server/braze/content-blocks");
  admin: typeof import("@/server/actions/admin");
};
let m: Mods;
let id: string;
let referenced: string[];

/** The demo campaign's deal block and footer block, and the variables its copy quotes. */
const PRICE_BLOCK = "Catalog_retention_p23";
const FOOTER_BLOCK = "V-footer-general-without-socials_LOC";
const PRICES = "{% assign price_1m-2y_basic = '$3.39' %}{% assign price_2y_basic = '$81.36' %}{% assign link_currency = '' %}";
const WHOLE_EMAIL = fs.readFileSync(
  path.join(process.cwd(), "src/server/templates/source/uat-2026-11-26/V-Billings_26Q4_October_EB2_2y72_Main_A.html"),
  "utf8",
);

/** A Braze workspace in memory: its content blocks and the templates made in it. */
const fake = {
  blocks: [] as string[],
  /** What each block holds, by name; a block not listed here holds a harmless comment. */
  contents: new Map<string, string>(),
  templates: new Map<string, { name: string; body: string }>(),
  images: [] as string[],
  /** The bytes the media library received, by the address it gave them. */
  imageBytes: new Map<string, Buffer>(),
  calls: [] as string[],
  /** When set, the read-back after an upload breaks off, as Braze's edge did on 7 Dec. */
  infoBreaks: false,
};

const blockContent = (name: string) => fake.contents.get(name) ?? `<!-- ${name} -->`;

/** The email as a reader gets it: each content block replaced by what it holds, as Braze does. */
const expand = (html: string): string =>
  html.replace(/\{\{content_blocks\.\$\{([^}]+)\}\}\}/g, (_m, name: string) => blockContent(name));
const count = (html: string, pattern: RegExp) => html.match(pattern)?.length ?? 0;
const CTA = /<a [^>]*border-radius: 50px/g;

function fakeFetch(input: string, init?: RequestInit): Promise<Response> {
  const url = new URL(input);
  const call = `${init?.method ?? "GET"} ${url.pathname}`;
  fake.calls.push(call);
  const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));
  if (url.hostname === "braze-images.com") {
    const bytes = fake.imageBytes.get(url.toString());
    return Promise.resolve(
      bytes ? new Response(new Uint8Array(bytes), { headers: { "content-type": "image/png" } }) : new Response("", { status: 404 }),
    );
  }
  if (call === "POST /media_library/create") {
    const form = init?.body as FormData;
    const file = form.get("asset_file") as Blob | null;
    if (!(file instanceof Blob) || file.size === 0) return json({ message: "Either asset_url or asset_file must be provided." }, 400);
    const url = `https://braze-images.com/appboy/communication/assets/image_assets/images/${fake.images.length + 1}/original.png`;
    fake.images.push(url);
    return file.arrayBuffer().then((b) => {
      fake.imageBytes.set(url, Buffer.from(b));
      return json({ new_assets: [{ name: form.get("name"), size: file.size, url, ext: "png" }], errors: [] });
    });
  }
  const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, string>) : {};
  switch (call) {
    case "GET /content_blocks/list":
      return json({ content_blocks: fake.blocks.map((name) => ({ content_block_id: `cb-${name}`, name })) });
    case "GET /content_blocks/info": {
      const name = (url.searchParams.get("content_block_id") ?? "").replace(/^cb-/, "");
      return fake.blocks.includes(name)
        ? json({ content_block_id: `cb-${name}`, name, content: blockContent(name) })
        : json({ message: "not found" }, 404);
    }
    case "POST /templates/email/create": {
      const templateId = `tpl-${fake.templates.size + 1}`;
      fake.templates.set(templateId, { name: body.template_name, body: body.body });
      return json({ email_template_id: templateId, message: "success" }, 201);
    }
    case "POST /templates/email/update":
      fake.templates.set(body.email_template_id, { name: body.template_name, body: body.body });
      return json({ message: "success" });
    case "GET /templates/email/info": {
      if (fake.infoBreaks) return Promise.reject(new TypeError("terminated"));
      const t = fake.templates.get(url.searchParams.get("email_template_id") ?? "");
      return t ? json({ template_name: t.name, body: t.body }) : json({ message: "not found" }, 404);
    }
  }
  return json({ message: `unexpected ${call}` }, 500);
}

const signInAs = async (email: string) => {
  cookieJar = new Map();
  expect(await m.auth.signIn(email, "demo1234")).not.toBeNull();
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
    render: await import("@/server/actions/render"),
    braze: await import("@/server/actions/braze"),
    upload: await import("@/server/braze/upload"),
    assets: await import("@/server/actions/assets"),
    blocks: await import("@/server/braze/content-blocks"),
    admin: await import("@/server/actions/admin"),
  };
  await signInAs("dev@nordsec.com");
  id = (await m.campaigns.listCampaigns()).find((c) => c.name === "Renewal_EarlyRenewal-26Q4_LT")!.id;
  await m.render.assembleCampaign(id);
  referenced = [...new Set((await m.render.rendersForCampaign(id)).flatMap((r) => m.blocks.blocksIn(r.html)))];
}, 180_000);

beforeEach(async () => {
  vi.stubEnv("BRAZE_API_KEY", "test-key");
  vi.stubEnv("BRAZE_REST_ENDPOINT", "https://rest.iad-07.braze.com");
  vi.stubEnv("BRAZE_WORKSPACE_NAME", "Braze UAT");
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
  m.blocks.clearContentBlockCache();
  fake.calls = [];
  fake.contents = new Map([[PRICE_BLOCK, PRICES]]);
  await signInAs("dev@nordsec.com");
});

describe("uploading a campaign to Braze", () => {
  it("names every missing content block and writes nothing", async () => {
    fake.blocks = referenced.slice(1);
    const out = await m.braze.uploadToBraze(id);
    expect(out.ok).toBe(false);
    expect(!out.ok && out.message).toContain(referenced[0]);
    expect(fake.calls.filter((c) => c.startsWith("POST"))).toEqual([]);
  });

  it("creates one template per email, read back byte for byte", async () => {
    fake.blocks = [...referenced, "unrelated_block"];
    const emails = (await m.render.rendersForCampaign(id)).filter((r) => r.channel === "email");
    const out = await m.braze.uploadToBraze(id);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.emails).toHaveLength(emails.length);
    expect(out.emails.every((e) => e.action === "created" && e.verified)).toBe(true);
    expect(new Set(out.emails.map((e) => e.name)).size).toBe(emails.length);
    // Named as the team's naming page says: the campaign name, then the send.
    for (const e of out.emails) expect(e.name).toMatch(/^Renewal_EarlyRenewal-26Q4_LT-(Main|Reminder-\d+)$/);
    // The campaign's images went to the media library, and only their addresses changed.
    expect(emails.some((e) => m.upload.unhostedImages(e.html).length > 0)).toBe(true);
    expect(out.images.length).toBeGreaterThan(0);
    expect(out.images.every((i) => i.action === "uploaded" && fake.images.includes(i.url))).toBe(true);
    const bodies = [...fake.templates.values()].map((t) => t.body);
    expect(bodies.every((b) => m.upload.unhostedImages(b).length === 0)).toBe(true);
    const blankHosted = (b: string) => b.replace(/src="https:\/\/braze-images\.com[^"]*"/g, 'src=""');
    const blankPlaceholder = (b: string) => b.replace(/src="https:\/\/[^"]*\.invalid\/[^"]*"/g, 'src=""');
    expect(bodies.map(blankHosted).sort()).toEqual(emails.map((e) => blankPlaceholder(e.html)).sort());
    // One email per template, as the reader gets it: one document, one button.
    for (const b of bodies.map(expand)) {
      expect(count(b, /<html\b/g)).toBe(1);
      expect(count(b, /<!DOCTYPE/gi)).toBe(1);
      expect(count(b, CTA)).toBe(1);
    }
  });

  it("refuses a content block that is a whole email, and writes nothing", async () => {
    fake.blocks = referenced;
    fake.contents.set(FOOTER_BLOCK, WHOLE_EMAIL);
    const html = (await m.render.rendersForCampaign(id)).find((r) => r.channel === "email")!.html;
    expect(count(expand(html), /<html\b/g)).toBe(2);
    expect(count(expand(html), CTA)).toBe(2);
    const out = await m.braze.uploadToBraze(id);
    expect(out.ok).toBe(false);
    expect(!out.ok && out.message).toContain(`${FOOTER_BLOCK} is a whole email`);
    expect(fake.calls.filter((c) => c.startsWith("POST"))).toEqual([]);
  });

  it("refuses an email whose price variables no content block sets, and writes nothing", async () => {
    fake.blocks = referenced;
    fake.contents.set(PRICE_BLOCK, "{% assign price_1m-2y_standard = '$3.39' %}");
    const out = await m.braze.uploadToBraze(id);
    expect(out.ok).toBe(false);
    expect(!out.ok && out.message).toContain("{{price_1m-2y_basic}}");
    expect(!out.ok && out.message).toContain("{{price_2y_basic}}");
    expect(fake.calls.filter((c) => c.startsWith("POST"))).toEqual([]);
  });

  it("uploads with a warning when no block sets the CTA link variable, since Braze leaves the link as it is", async () => {
    fake.blocks = referenced;
    fake.contents.set(PRICE_BLOCK, "{% assign price_1m-2y_basic = '$3.39' %}{% assign price_2y_basic = '$81.36' %}");
    await m.db.update(m.schema.brazeTemplates).set({ htmlHash: "older" });
    const out = await m.braze.uploadToBraze(id);
    if (!out.ok) throw new Error(out.message);
    expect(out.warnings.some((w) => w.includes("{{link_currency}}"))).toBe(true);
  });

  it("finds price variables set by a block the deal block includes", async () => {
    const nested = "CurrencyConverter-retention_p23";
    fake.blocks = [...referenced, nested];
    fake.contents.set(PRICE_BLOCK, `{{content_blocks.\${${nested}}}}`);
    fake.contents.set(nested, PRICES);
    await m.db.update(m.schema.brazeTemplates).set({ htmlHash: "older" });
    const out = await m.braze.uploadToBraze(id);
    expect(out.ok).toBe(true);
  });

  it("uploading again changes nothing in Braze", async () => {
    fake.blocks = referenced;
    const out = await m.braze.uploadToBraze(id);
    expect(out.ok && out.emails.every((e) => e.action === "unchanged")).toBe(true);
    expect(out.ok && out.images.every((i) => i.action === "reused")).toBe(true);
    expect(fake.calls.filter((c) => c.startsWith("POST"))).toEqual([]);
  });

  it("renames a template whose name is out of date, in place, even when its bytes are the same", async () => {
    fake.blocks = referenced;
    const before = fake.templates.size;
    const [row] = await m.db.select().from(m.schema.brazeTemplates).limit(1);
    const right = row.templateName;
    await m.db.update(m.schema.brazeTemplates).set({ templateName: `${right}-A-·-Main` }).where(eq(m.schema.brazeTemplates.id, row.id));
    const out = await m.braze.uploadToBraze(id);
    expect(out.ok && out.emails.find((e) => e.templateId === row.templateId)).toMatchObject({ name: right, action: "updated" });
    expect(fake.templates.get(row.templateId)?.name).toBe(right);
    expect(fake.templates.size).toBe(before);
  });

  it("updates the same template, never a second one, once an email's bytes differ", async () => {
    fake.blocks = referenced;
    const before = fake.templates.size;
    await m.db.update(m.schema.brazeTemplates).set({ htmlHash: "older" });
    const out = await m.braze.uploadToBraze(id);
    expect(out.ok && out.emails.every((e) => e.action === "updated" && e.verified)).toBe(true);
    expect(fake.templates.size).toBe(before);
  });

  it("says the check could not run when the read-back breaks off, not that Braze stored other bytes", async () => {
    fake.blocks = referenced;
    fake.infoBreaks = true;
    await m.db.update(m.schema.brazeTemplates).set({ htmlHash: "older" });
    const out = await m.braze.uploadToBraze(id);
    fake.infoBreaks = false;
    expect(out.ok).toBe(true);
    expect(out.ok && out.emails.every((e) => e.action === "updated" && !e.verified && e.unchecked)).toBe(true);
    expect(out.ok && out.warnings.join(" ")).toMatch(/couldn't read it back to check/);
    expect(out.ok && out.warnings.join(" ")).not.toMatch(/stored a different body/);
  });

  it("keeps UAT and production apart when only the key differs", async () => {
    fake.blocks = referenced;
    vi.stubEnv("BRAZE_API_KEY", "production-key");
    const out = await m.braze.uploadToBraze(id);
    expect(out.ok && out.emails.every((e) => e.action === "created")).toBe(true);
  });

  it("is refused for a copywriter, before any call to Braze", async () => {
    await signInAs("copy@nordsec.com");
    const out = await m.braze.uploadToBraze(id);
    expect(out.ok).toBe(false);
    expect(fake.calls).toEqual([]);
  });

  it("uploads to production only once production is configured, as its own workspace", async () => {
    fake.blocks = referenced;
    const refused = await m.braze.uploadToBraze(id, "production");
    expect(!refused.ok && refused.message).toContain("BRAZE_PROD_API_KEY");
    vi.stubEnv("BRAZE_PROD_API_KEY", "a-third-key");
    vi.stubEnv("BRAZE_PROD_REST_ENDPOINT", "https://rest.iad-07.braze.com");
    const out = await m.braze.uploadToBraze(id, "production");
    expect(out.ok && out.workspace).toBe("Braze production");
    expect(out.ok && out.emails.every((e) => e.action === "created")).toBe(true);
  });

  it("is refused without a Braze key", async () => {
    vi.stubEnv("BRAZE_API_KEY", "");
    const out = await m.braze.uploadToBraze(id);
    expect(!out.ok && out.message).toContain("Braze isn't connected");
  });
});

describe("an animated GIF hero", () => {
  it("reaches the media library with every frame", async () => {
    await signInAs("design@nordsec.com");
    const heroId = (await m.assets.assetsForCampaign(id)).find((a) => a.kind === "hero")!.id;
    const form = new FormData();
    form.set("assetId", heroId);
    form.set("altText", "A phone that blocks a call");
    form.set("file", new File([new Uint8Array(await animatedGif({ width: 1200, height: 675, frames: 2 }))], "anim.gif", { type: "image/gif" }));
    await m.assets.uploadAssetVersion(form);
    await m.assets.approveAsset(heroId);
    await signInAs("dev@nordsec.com");
    await m.render.assembleCampaign(id);

    fake.blocks = referenced;
    const out = await m.braze.uploadToBraze(id);
    if (!out.ok) throw new Error(out.message);
    const gif = out.images.find((i) => i.file.endsWith(".gif"));
    expect(gif?.action).toBe("uploaded");
    expect(await frameCount(fake.imageBytes.get(gif!.url)!)).toBe(2);
  });
});

describe("icons picked from the team's set", () => {
  it("go into the media library once per icon and show at 42px in the uploaded email", async () => {
    const { eq } = await import("drizzle-orm");
    const { contentItems, contentVersions } = m.schema;
    const items = (await m.db.select().from(contentItems).where(eq(contentItems.campaignId, id))).filter((i) => i.channel === "email");
    const brief = (await m.db.query.briefs.findFirst({ where: eq(m.schema.briefs.campaignId, id) }))!;
    const briefVersion = (await m.db.query.briefVersions.findFirst({ where: eq(m.schema.briefVersions.id, brief.currentVersionId!) }))!;
    const spec = structuredClone(briefVersion.spec!);
    spec.details.emailTemplate = { ...spec.details.emailTemplate, text: "icons", image: "standard" };
    await m.db.update(m.schema.briefVersions).set({ spec }).where(eq(m.schema.briefVersions.id, briefVersion.id));
    for (const item of items) {
      const [version] = await m.db.select().from(contentVersions).where(eq(contentVersions.id, item.currentVersionId!));
      const payload = version.payload as unknown as { body: { opening: object; bullets: unknown[] } };
      const line = (text: string) => ({ ...payload.body.opening, text });
      payload.body.bullets = ["Antivirus", "Call protection", "Dark Web Monitor"].map((lead) => ({ lead: line(lead), text: line(`${lead} is on.`) }));
      await m.db.update(contentVersions).set({ payload: payload as never }).where(eq(contentVersions.id, version.id));
    }

    for (const n of [1, 2, 3]) await m.assets.createAssetSlot(id, "icon", `Bullet icon ${n}`);
    const slots = (await m.assets.assetsForCampaign(id)).filter((a) => a.kind === "icon");
    expect(slots).toHaveLength(3);
    await m.assets.pickLibraryIcon(slots[0].id, "icon-threat-protection");
    await m.assets.pickLibraryIcon(slots[1].id, "icon-hangup");
    await m.assets.pickLibraryIcon(slots[2].id, "icon-threat-protection");
    const picked = (await m.assets.assetsForCampaign(id)).filter((a) => a.kind === "icon");
    expect(picked.map((a) => [a.status, a.version?.source, a.version?.altText])).toEqual([
      ["approved", "library_reuse", "Threat protection"],
      ["approved", "library_reuse", "Hangup"],
      ["approved", "library_reuse", "Threat protection"],
    ]);
    await expect(m.assets.pickLibraryIcon(slots[0].id, "NordVPN-logo")).rejects.toThrow(/not in the team's set/);

    await m.render.assembleCampaign(id);
    fake.blocks = referenced;
    const out = await m.braze.uploadToBraze(id);
    if (!out.ok) throw new Error(out.message);

    const icons = out.images.filter((i) => i.file.startsWith("icon-"));
    expect(icons.map((i) => [i.file, i.action]).sort()).toEqual([
      ["icon-hangup.png", "uploaded"],
      ["icon-threat-protection.png", "uploaded"],
    ]);
    expect(new Set(icons.map((i) => i.url)).size).toBe(2);
    const threat = icons.find((i) => i.file === "icon-threat-protection.png")!;
    const shipped = fs.readFileSync(path.join(process.cwd(), "public/email-icons/icon-threat-protection.png"));
    expect(fake.imageBytes.get(threat.url)?.equals(shipped)).toBe(true);

    expect(out.emails.length).toBeGreaterThan(0);
    for (const t of out.emails.map((e) => fake.templates.get(e.templateId)!)) {
      const rows = [...t.body.matchAll(/<img alt="([^"]*)" height="42" src="([^"]*)"[^>]*width="42"/g)];
      const untagged = rows.map((r) => r[1].replace(/\{%[^%]*%\}/g, ""));
      expect(untagged).toEqual(["Threat protection", "Hangup", "Threat protection"]);
      expect(rows[0][2]).toBe(threat.url);
      expect(rows[2][2]).toBe(threat.url);
    }

    const hosted = fake.images.length;
    const again = await m.braze.uploadToBraze(id);
    if (!again.ok) throw new Error(again.message);
    expect(fake.images.length).toBe(hosted);
  });
});

describe("images already in the Braze media library", () => {
  const inLibrary = (name: string, bytes: Buffer) => {
    const url = `https://braze-images.com/appboy/communication/assets/image_assets/images/${name}/original.png`;
    fake.imageBytes.set(url, bytes);
    return url;
  };
  const bodies = (out: { emails: Array<{ templateId: string }> }) => out.emails.map((e) => fake.templates.get(e.templateId)!.body);

  it("a pasted hero address goes into the emails as it is, and nothing is uploaded", async () => {
    const { default: sharp } = await import("sharp");
    const pasted = inLibrary(
      "pasted-hero",
      await sharp({ create: { width: 1200, height: 675, channels: 3, background: { r: 200, g: 40, b: 90 } } }).png().toBuffer(),
    );
    await signInAs("design@nordsec.com");
    const heroId = (await m.assets.assetsForCampaign(id)).find((a) => a.kind === "hero")!.id;
    await m.assets.pasteBrazeImage({ assetId: heroId, url: pasted, altText: "A phone that blocks a call" });
    await m.assets.approveAsset(heroId);
    await signInAs("dev@nordsec.com");
    await m.render.assembleCampaign(id);
    fake.calls = [];

    fake.blocks = referenced;
    const out = await m.braze.uploadToBraze(id);
    if (!out.ok) throw new Error(out.message);
    expect(fake.calls).not.toContain("POST /media_library/create");
    expect(out.images.some((i) => i.url === pasted)).toBe(false);
    expect(bodies(out).every((b) => b.includes(`src="${pasted}"`))).toBe(true);
  });

  it("a team icon an admin marked as in Braze is picked with its address and not uploaded", async () => {
    const iconUrl = inLibrary("icon-check", fs.readFileSync(path.join(process.cwd(), "public/email-icons/icon-check.png")));
    cookieJar = new Map();
    expect(await m.auth.signIn("admin@nordsec.com", "changeme-now")).not.toBeNull();
    expect(await m.admin.updateTeamIconUrl("icon-check", iconUrl)).toEqual({ ok: true });

    await signInAs("design@nordsec.com");
    const slot = (await m.assets.assetsForCampaign(id)).filter((a) => a.kind === "icon")[1];
    await m.assets.pickLibraryIcon(slot.id, "icon-check");
    await signInAs("dev@nordsec.com");
    await m.render.assembleCampaign(id);
    fake.calls = [];

    const out = await m.braze.uploadToBraze(id);
    if (!out.ok) throw new Error(out.message);
    expect(fake.calls).not.toContain("POST /media_library/create");
    expect(bodies(out).every((b) => b.includes(`src="${iconUrl}"`))).toBe(true);
  });
});

describe("a Braze template's name", () => {
  const axis = (key: string, values: string[]) => ({ key, label: key, values: values.map((v) => ({ key: v.toLowerCase(), label: v })) });

  it("leaves out axes with one value and the DP branch, as the campaign that read -Main-A-·-Main did", async () => {
    const { templateNameFor } = await import("@/server/braze/upload");
    const single = [axis("variant", ["A"]), axis("sequence", ["Main"])];
    expect(templateNameFor("V-Upgrade-Complete-26Q4-December-2y98.16", "Main", single, "sequence=main|variant=a")).toBe(
      "V-Upgrade-Complete-26Q4-December-2y98.16-Main",
    );
    const dp = [axis("pricing", ["Main", "DP"])];
    expect(templateNameFor("C", "Reminder 1", dp, "pricing=main")).toBe("C-Reminder-1");
  });

  it("names a real A/B variant last", async () => {
    const { templateNameFor } = await import("@/server/braze/upload");
    expect(templateNameFor("C", "Main", [axis("variant", ["A", "B"])], "variant=b")).toBe("C-Main-B");
  });
});
