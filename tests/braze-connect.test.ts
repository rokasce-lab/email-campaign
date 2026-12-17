import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { reportingLink } from "@/lib/reporting";
import { copyPayload } from "@/lib/schemas/copy";

/**
 * The hand-over after the emails: app copy as a content block, the Canvas
 * link and the reporting link, through the app's own actions on the demo
 * seed's Output campaign, against a fake Braze held in memory. No network.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-braze-connect-"));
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
  braze: typeof import("@/server/actions/braze");
  appBlock: typeof import("@/server/braze/app-block");
  canvas: typeof import("@/server/braze/canvas");
  status: typeof import("@/server/braze/status");
};
let m: Mods;
let id: string;

type FakeCanvas = {
  name: string;
  draft: boolean;
  steps: Array<{ name: string; channels: string[]; messages?: Record<string, { channel: string; subject?: string; body: string }> }>;
};
/** One Braze workspace per API key. */
const workspace = () => ({
  blocks: new Map<string, { name: string; content: string }>(),
  canvases: new Map<string, FakeCanvas>(),
  templates: new Map<string, { body: string }>(),
});
const fake = { byKey: new Map<string, ReturnType<typeof workspace>>(), calls: [] as string[], copiesAreDrafts: true };
const ws = (key: string) => fake.byKey.get(key) ?? fake.byKey.set(key, workspace()).get(key)!;

function fakeFetch(input: string, init?: RequestInit): Promise<Response> {
  const url = new URL(input);
  const call = `${init?.method ?? "GET"} ${url.pathname}`;
  fake.calls.push(call);
  const w = ws(String((init?.headers as Record<string, string>).authorization).replace("Bearer ", ""));
  const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));
  const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, string>) : {};
  switch (call) {
    case "POST /content_blocks/create": {
      if ([...w.blocks.values()].some((b) => b.name === body.name)) return json({ message: "Content Block name already exists" }, 400);
      const blockId = `block-${w.blocks.size + 1}`;
      w.blocks.set(blockId, { name: body.name, content: body.content });
      return json({ content_block_id: blockId, liquid_tag: `{{content_blocks.\${${body.name}}}}`, message: "success" }, 201);
    }
    case "POST /content_blocks/update": {
      const b = w.blocks.get(body.content_block_id);
      if (!b) return json({ message: "not found" }, 404);
      b.content = body.content;
      return json({ message: "success" });
    }
    case "GET /content_blocks/info": {
      const b = w.blocks.get(url.searchParams.get("content_block_id") ?? "");
      return b ? json({ name: b.name, content: b.content }) : json({ message: "not found" }, 404);
    }
    case "GET /templates/email/info": {
      const t = w.templates.get(url.searchParams.get("email_template_id") ?? "");
      return t ? json({ body: t.body }) : json({ message: "not found" }, 404);
    }
    case "GET /canvas/list":
      return json({
        canvases: url.searchParams.get("page") === "0" ? [...w.canvases].map(([cid, c]) => ({ id: cid, name: c.name, last_edited: "2026-11-20T10:00:00+00:00" })) : [],
      });
    case "GET /canvas/details": {
      const c = w.canvases.get(url.searchParams.get("canvas_id") ?? "");
      return c ? json({ name: c.name, draft: c.draft, archived: false, steps: c.steps }) : json({ message: "Canvas not found" }, 404);
    }
    case "POST /canvas/duplicate": {
      const base = w.canvases.get(body.canvas_id);
      if (!base) return json({ message: "Canvas not found" }, 404);
      const newId = `canvas-copy-${w.canvases.size + 1}`;
      w.canvases.set(newId, { ...base, name: body.name, draft: fake.copiesAreDrafts });
      // Like Braze, the reply does not name the copy: it is found in the list.
      return json({ message: "success" }, 202);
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
    braze: await import("@/server/actions/braze"),
    appBlock: await import("@/server/braze/app-block"),
    canvas: await import("@/server/braze/canvas"),
    status: await import("@/server/braze/status"),
  };
  m.canvas.copyWait.ms = 0;
  await signInAs("dev@nordsec.com");
  id = (await m.campaigns.listCampaigns()).find((c) => c.name === "Renewal_EarlyRenewal-26Q4_LT")!.id;
}, 180_000);

beforeEach(async () => {
  vi.stubEnv("BRAZE_API_KEY", "uat-key");
  vi.stubEnv("BRAZE_REST_ENDPOINT", "https://rest.fra-02.braze.eu");
  vi.stubEnv("BRAZE_WORKSPACE_NAME", "Braze UAT");
  vi.stubEnv("BRAZE_PROD_API_KEY", "prod-key");
  vi.stubEnv("BRAZE_PROD_REST_ENDPOINT", "https://rest.fra-02.braze.eu");
  vi.stubEnv("BRAZE_CANVAS_DUPLICATE", "");
  vi.stubEnv("REPORTING_DASHBOARD_URL", "");
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
  fake.calls = [];
  fake.copiesAreDrafts = true;
  await signInAs("dev@nordsec.com");
});

describe("app copy as a Braze content block", () => {
  beforeEach(() => {
    vi.stubEnv("BRAZE_APP_COPY", "copy-enabled");
  });

  it("is switched off unless BRAZE_APP_COPY is on, before any call to Braze", async () => {
    vi.stubEnv("BRAZE_APP_COPY", "");
    const out = await m.braze.uploadAppCopyToBraze(id, "uat");
    expect(out).toEqual({ ok: false, message: expect.stringContaining("switched off") });
    expect(fake.calls).toEqual([]);
    expect((await m.status.brazeStatus(id)).canUploadAppCopy).toBe(false);
  });

  it("names a variable per field and prints nothing between them", () => {
    const vars = m.appBlock.appVariables([
      {
        touchpointKey: "main",
        send: "Main",
        block: "push",
        channel: "PUSH",
        variantKey: "_",
        variant: "",
        status: "approved",
        fields: [
          { path: "title", id: "main_push_title", label: "Title", text: "Save 70% today" },
          { path: "body", id: "main_push_body", label: "Body", text: "" },
        ],
      },
      {
        touchpointKey: "r1",
        send: "Reminder 1",
        block: "slide_up",
        channel: "SLIDE-UP",
        variantKey: "pricing=dp",
        variant: "DP",
        status: "approved",
        fields: [{ path: "body", id: "r1_slide_up_body_dp", label: "Body", text: 'Say "yes" {{first_name}}' }],
      },
    ]);
    expect(vars.map((v) => v.name)).toEqual(["cf_main_push_title", "cf_r1_slide_up_body_pricing_dp"]);
    const content = m.appBlock.appBlockContent("Deal {% x %}", vars);
    expect(content).not.toMatch(/\n/);
    expect(content).toContain('{% capture cf_r1_slide_up_body_pricing_dp %}Say "yes" {{first_name}}{% endcapture %}');
    // What is left once every tag is taken out is what a message would print: nothing.
    expect(content.replace(/\{% comment %\}.*?\{% endcomment %\}/, "").replace(/\{% capture \w+ %\}.*?\{% endcapture %\}/g, "")).toBe("");
    expect(m.appBlock.appBlockName("Cancellation Save/Deal — LT")).toBe("Cancellation_Save_Deal_LT_app_copy");
  });

  it("refuses a campaign with no app copy, before any call to Braze", async () => {
    const out = await m.braze.uploadAppCopyToBraze(id, "uat");
    expect(out).toEqual({ ok: false, message: expect.stringContaining("no push") });
    expect(fake.calls).toEqual([]);
  });

  it("creates the block once, then updates that block, per workspace", async () => {
    // Give the Output campaign a push message, as ticking Push in the details would.
    const email = (await m.db.query.contentItems.findMany()).find((i) => i.campaignId === id && i.channel === "email")!;
    const [push] = await m.db
      .insert(m.schema.contentItems)
      .values({ campaignId: id, channel: "push", touchpointKey: email.touchpointKey, variantKey: "_", status: "approved" })
      .returning();
    const write = async (title: string) => {
      const [v] = await m.db
        .insert(m.schema.contentVersions)
        .values({
          contentItemId: push.id,
          versionNo: title.length,
          authorType: "human",
          payload: copyPayload.parse({
            channel: "push",
            title: { text: title, source: "human" },
            body: { text: "Open the app to see it.", source: "human" },
          }),
        })
        .returning();
      await m.db.update(m.schema.contentItems).set({ currentVersionId: v.id }).where(eq(m.schema.contentItems.id, push.id));
    };
    await write("Your deal is waiting");

    const first = await m.braze.uploadAppCopyToBraze(id, "uat");
    expect(first).toMatchObject({ ok: true, workspace: "Braze UAT", action: "created", verified: true, variables: 2 });
    const again = await m.braze.uploadAppCopyToBraze(id, "uat");
    expect(again).toMatchObject({ ok: true, action: "unchanged" });

    await write("Your deal ends tonight");
    const changed = await m.braze.uploadAppCopyToBraze(id, "uat");
    expect(changed).toMatchObject({ ok: true, action: "updated", verified: true });
    expect(ws("uat-key").blocks.size).toBe(1);
    expect([...ws("uat-key").blocks.values()][0].content).toContain("Your deal ends tonight");

    // Production is its own workspace: its own block, and UAT's is untouched.
    const prod = await m.braze.uploadAppCopyToBraze(id, "production");
    expect(prod).toMatchObject({ ok: true, workspace: "Braze production", action: "created" });
    expect(ws("prod-key").blocks.size).toBe(1);

    const status = await m.status.brazeStatus(id);
    expect(status.workspaces.map((w) => [w.target, w.appCopy?.blockName])).toEqual([
      ["uat", first.ok && first.blockName],
      ["production", first.ok && first.blockName],
    ]);
    expect(status.variables.map((v) => v.name)).toEqual([`cf_${email.touchpointKey}_push_title`, `cf_${email.touchpointKey}_push_body`]);
  });

  it("quotes the deal's prices as its Braze variables, after including the deal block", async () => {
    const vars = [
      { name: "cf_main_push_body", send: "Main", channel: "Push", variant: "", label: "Body", text: "Just {{price_1m-2y_basic}}/month" },
    ];
    const plan = { prices: [{ literal: "$3.39", token: "{{price_1m-2y_basic}}" }], linkSuffix: "", include: "{{content_blocks.${Catalog_retention_p23}}}", offerDuration: "", footer: "" };
    const content = m.appBlock.appBlockContent("Deal", vars, plan);
    expect(content.indexOf("{{content_blocks.${Catalog_retention_p23}}}")).toBeLessThan(content.indexOf("{% capture cf_main_push_body %}"));
    expect(m.appBlock.appBlockContent("Deal", [{ ...vars[0], text: "No price here" }], plan)).not.toContain("content_blocks");

    const email = (await m.db.query.contentItems.findMany()).find((i) => i.campaignId === id && i.channel === "email")!;
    const [slide] = await m.db
      .insert(m.schema.contentItems)
      .values({ campaignId: id, channel: "slide_up", touchpointKey: email.touchpointKey, variantKey: "_", status: "approved" })
      .returning();
    const [v] = await m.db
      .insert(m.schema.contentVersions)
      .values({
        contentItemId: slide.id,
        versionNo: 1,
        authorType: "human",
        payload: copyPayload.parse({ channel: "slide_up", body: { text: "Keep it for $3.39/month ($81.36 in total).", source: "human" }, cta: {} }),
      })
      .returning();
    await m.db.update(m.schema.contentItems).set({ currentVersionId: v.id }).where(eq(m.schema.contentItems.id, slide.id));

    const body = (await m.appBlock.appVariablesFor(id)).find((x) => x.name === `cf_${email.touchpointKey}_slide_up_body`);
    expect(body?.text).toBe("Keep it for {{price_1m-2y_basic}}/month ({{price_2y_basic}} in total).");
  });

  it("is refused for a copywriter, before any call to Braze", async () => {
    await signInAs("copy@nordsec.com");
    expect((await m.braze.uploadAppCopyToBraze(id, "uat")).ok).toBe(false);
    expect((await m.braze.linkBrazeCanvas(id, "uat", "c1")).ok).toBe(false);
    expect(fake.calls).toEqual([]);
  });
});

describe("the Canvas a campaign became", () => {
  beforeEach(() => {
    ws("uat-key").canvases = new Map([
      ["11111111-aaaa-bbbb-cccc-000000000001", { name: "Base retention flow", draft: false, steps: [{ name: "Main", channels: ["email"] }, { name: "Nudge", channels: ["android_push", "ios_push"] }] }],
      ["11111111-aaaa-bbbb-cccc-000000000002", { name: "In-app only", draft: true, steps: [{ name: "Modal", channels: ["trigger_in_app_message"] }] }],
    ]);
  });

  it("lists the workspace's Canvases", async () => {
    const out = await m.braze.canvasesInBraze(id, "uat");
    expect("canvases" in out && out.canvases.map((c) => c.name)).toEqual(["Base retention flow", "In-app only"]);
  });

  it("links one, and says which of the campaign's channels it does not send", async () => {
    const out = await m.braze.linkBrazeCanvas(id, "uat", "11111111-aaaa-bbbb-cccc-000000000002");
    expect(out).toMatchObject({ ok: true, copied: false, canvas: { name: "In-app only", draft: true } });
    expect(out.ok && out.warnings).toEqual(["No step of this Canvas sends: Email."]);

    const better = await m.braze.linkBrazeCanvas(id, "uat", "11111111-aaaa-bbbb-cccc-000000000001");
    expect(better.ok && better.warnings).toEqual([]);
    // One Canvas per campaign and workspace: the second link replaced the first.
    const status = await m.status.brazeStatus(id);
    expect(status.workspaces[0].canvas).toMatchObject({ id: "11111111-aaaa-bbbb-cccc-000000000001", name: "Base retention flow" });
    expect(status.workspaces[1].canvas).toBeNull();
    expect(await m.braze.checkBrazeCanvas(id, "uat")).toMatchObject({ ok: true, canvas: { name: "Base retention flow" } });
    expect(await m.braze.checkBrazeCanvas(id, "production")).toBeNull();
  });

  it("refuses an id Braze does not know, and keeps the link it had", async () => {
    const out = await m.braze.linkBrazeCanvas(id, "uat", "nope");
    expect(out).toEqual({ ok: false, message: expect.stringContaining("Canvas not found") });
    expect((await m.status.brazeStatus(id)).workspaces[0].canvas?.name).toBe("Base retention flow");
  });

  it("does not copy a Canvas unless that is switched on", async () => {
    const out = await m.braze.linkBrazeCanvas(id, "uat", "11111111-aaaa-bbbb-cccc-000000000001", true);
    expect(out).toEqual({ ok: false, message: expect.stringContaining("switched off") });
    expect(fake.calls).toEqual([]);
  });

  it("copies a base Canvas as a draft named after the campaign, and links the copy", async () => {
    vi.stubEnv("BRAZE_CANVAS_DUPLICATE", "duplicate-enabled");
    const out = await m.braze.linkBrazeCanvas(id, "uat", "11111111-aaaa-bbbb-cccc-000000000001", true);
    expect(out).toMatchObject({ ok: true, copied: true, canvas: { draft: true }, warnings: [] });
    const status = await m.status.brazeStatus(id);
    expect(status.canCopyCanvas).toBe(true);
    expect(status.workspaces[0].canvas?.id).toMatch(/^canvas-copy-/);
    expect(out.ok && out.canvas.name).not.toBe("Base retention flow");
  });

  it("offers each workspace the template types with a Canvas there, set by an admin only", async () => {
    const admin = await import("@/server/actions/admin");
    const rows = [
      { name: "Retention", uat: "11111111-aaaa-bbbb-cccc-000000000001", production: "" },
      { name: "X-sell", uat: "", production: "22222222-aaaa-bbbb-cccc-000000000002" },
    ];
    await expect(admin.updateCanvasTemplates(rows)).rejects.toThrow();

    cookieJar = new Map();
    expect(await m.auth.signIn("admin@nordsec.com", "changeme-now")).not.toBeNull();
    expect(await admin.updateCanvasTemplates([{ name: "Retention", uat: "", production: "" }])).toEqual({
      ok: false,
      error: "Every template type needs a Canvas id for at least one workspace.",
    });
    expect(await admin.updateCanvasTemplates([rows[0], { ...rows[0], name: "retention" }])).toMatchObject({ ok: false });
    expect(await admin.updateCanvasTemplates(rows)).toEqual({ ok: true });
    await signInAs("dev@nordsec.com");

    const status = await m.status.brazeStatus(id);
    expect(status.workspaces.map((w) => [w.target, w.templates])).toEqual([
      ["uat", [{ name: "Retention", canvasId: rows[0].uat }]],
      ["production", [{ name: "X-sell", canvasId: rows[1].production }]],
    ]);
  });

  it("names the copy as the person confirmed it, refuses a name with spaces, and copies one that only breaks the naming rules", async () => {
    vi.stubEnv("BRAZE_CANVAS_DUPLICATE", "duplicate-enabled");
    const { setConfig } = await import("@/server/config");
    const { NO_RULES, namingRules } = await import("@/lib/rules/team-rules");
    const userId = (await m.db.query.users.findFirst())!.id;
    const naming = namingRules.parse({
      parts: [
        { label: "Product", kind: "oneOf", values: ["V", "P"], optional: false, scope: "campaign" },
        { label: "Campaign type", kind: "words", optional: false, scope: "campaign" },
        { label: "Year and Q", kind: "yearQuarter", optional: false, scope: "campaign" },
      ],
      examples: ["V-Retention-25Q4"],
    });
    await setConfig("teamRules", { ...NO_RULES, naming }, userId);
    try {
      const before = fake.calls.length;
      const spaced = await m.braze.linkBrazeCanvas(id, "uat", "11111111-aaaa-bbbb-cccc-000000000001", true, "Renewal test copy");
      expect(spaced).toEqual({ ok: false, message: expect.stringContaining("Leave out spaces") });
      expect(fake.calls.length).toBe(before);

      const offRule = await m.braze.linkBrazeCanvas(id, "uat", "11111111-aaaa-bbbb-cccc-000000000001", true, "Renewal_EarlyRenewal-Canvas_LT");
      expect(offRule).toMatchObject({ ok: true, copied: true, canvas: { name: "Renewal_EarlyRenewal-Canvas_LT" } });
    } finally {
      await setConfig("teamRules", NO_RULES, userId);
    }
  });

  it("checks every step against the campaign's uploaded emails and blocks", async () => {
    const { brazeConfig } = await import("@/server/braze/client");
    const config = brazeConfig("uat");
    if (!config || "error" in config) throw new Error("UAT not configured in the test");
    const emails = (await m.db.query.contentItems.findMany()).filter((i) => i.campaignId === id && i.channel === "email");
    const main = "<html>\r\n  <p>Main email {{content_blocks.${Deal_block}}}</p>\r\n</html>";
    const reminder = "<html><p>Reminder email</p></html>";
    for (const [i, [templateId, body]] of ([["tpl-main", main], ["tpl-r1", reminder]] as const).entries()) {
      ws("uat-key").templates.set(templateId, { body });
      await m.db.insert(m.schema.brazeTemplates).values({
        campaignId: id,
        contentItemId: emails[i].id,
        workspace: config.workspaceId,
        templateId,
        templateName: i === 0 ? "Campaign · Main" : "Campaign · Reminder 1",
        htmlHash: "x",
        uploadedAt: new Date(),
      });
    }
    const canvas: FakeCanvas = {
      name: "Checked flow",
      draft: true,
      steps: [
        // The same email as uploaded, reflowed the way Braze may store it.
        { name: "Main", channels: ["email"], messages: { v1: { channel: "email", subject: "Hi", body: "<html> <p>Main email {{content_blocks.${Deal_block}}}</p> </html>" } } },
        { name: "Reminder", channels: ["email"], messages: { v2: { channel: "email", subject: "Old offer", body: "<p>The template's email</p>" } } },
        { name: "Send in-app", channels: ["webhook"], messages: { v3: { channel: "webhook", body: "{{content_blocks.${Deal_block}}} {{content_blocks.${TEST_Blog_DE}}}" } } },
      ],
    };
    ws("uat-key").canvases.set("checked", canvas);

    const before = await m.braze.linkBrazeCanvas(id, "uat", "checked");
    expect(before.ok && before.warnings).toEqual([
      'Step "Reminder" sends an email that isn\'t one of this campaign\'s (subject "Old offer"). Pick the uploaded template in Braze.',
      'Step "Send in-app" names the content block TEST_Blog_DE, which this campaign doesn\'t use.',
      'The uploaded email "Campaign · Reminder 1" isn\'t sent by any step yet.',
    ]);

    canvas.steps[1].messages = { v2: { channel: "email", subject: "Reminder", body: reminder } };
    canvas.steps[2].messages = { v3: { channel: "webhook", body: "{{content_blocks.${Deal_block}}}" } };
    const after = await m.braze.checkBrazeCanvas(id, "uat");
    expect(after).toMatchObject({ ok: true, warnings: [], notes: ["Every email step sends one of this campaign's 2 uploaded emails, and each is used."] });

    ws("uat-key").templates.clear();
    await m.db.delete(m.schema.brazeTemplates);
  });

  it("says so loudly when a copy comes back launched", async () => {
    vi.stubEnv("BRAZE_CANVAS_DUPLICATE", "duplicate-enabled");
    fake.copiesAreDrafts = false;
    // A second copy needs its own name to be found by, so link away from the first.
    ws("uat-key").canvases.clear();
    ws("uat-key").canvases.set("base", { name: "Base", draft: false, steps: [{ name: "Main", channels: ["email"] }] });
    const out = await m.braze.linkBrazeCanvas(id, "uat", "base", true);
    expect(out.ok && out.warnings[0]).toContain("NOT a draft");
  });
});

describe("the reporting link", () => {
  const values = { canvas_id: "abc 1", campaign_slug: "renewal-26q4", jira_key: "" };

  it("is absent until a dashboard is configured", () => {
    expect(reportingLink(undefined, values)).toBeNull();
    expect(reportingLink("  ", values)).toBeNull();
  });

  it("fills the dashboard's filters from the campaign", () => {
    expect(reportingLink("https://looker.example.com/dashboards/12?Canvas+ID={canvas_id}&UTM={campaign_slug}", values)).toEqual({
      url: "https://looker.example.com/dashboards/12?Canvas+ID=abc%201&UTM=renewal-26q4",
    });
  });

  it("waits for what the campaign does not have yet", () => {
    expect(reportingLink("https://l.example.com/d/1?c={canvas_id}&j={jira_key}", { ...values, canvas_id: null })).toEqual({
      waitingFor: ["a linked Canvas", "the Jira ticket"],
    });
  });

  it("explains a dashboard address it cannot use", () => {
    expect(reportingLink("http://looker.example.com/d/1", values)).toEqual({ error: expect.stringContaining("https://") });
    expect(reportingLink("https://looker.example.com/d/1?c={canvas}", values)).toEqual({ error: expect.stringContaining("{canvas}") });
  });

  it("follows production's Canvas once one is linked there", async () => {
    vi.stubEnv("REPORTING_DASHBOARD_URL", "https://looker.example.com/dashboards/12?Canvas+ID={canvas_id}");
    ws("prod-key").canvases.set("prod-canvas", { name: "Live flow", draft: false, steps: [{ name: "Main", channels: ["email"] }] });
    expect((await m.status.brazeStatus(id)).reporting).toMatchObject({ url: expect.stringMatching(/Canvas\+ID=(?!prod-canvas)/) });
    expect((await m.braze.linkBrazeCanvas(id, "production", "prod-canvas")).ok).toBe(true);
    expect((await m.status.brazeStatus(id)).reporting).toEqual({ url: "https://looker.example.com/dashboards/12?Canvas+ID=prod-canvas" });
  });
});
