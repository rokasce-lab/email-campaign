import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { beforeAll, describe, expect, it, vi } from "vitest";
import JSZip from "jszip";
import { desc, eq, sql } from "drizzle-orm";

/**
 * The export zip of the demo campaign that has every channel: with the Step 1
 * translation wrapper on, its app messages come tagged, with ids that are
 * unique across the campaign; with it off, the sheet is the plain one.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-app-message-export-"));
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
  render: typeof import("@/server/actions/render");
  exportRoute: typeof import("@/app/campaigns/[id]/export/route");
};
let m: Mods;
let db: typeof import("@/server/db").db;
let briefVersions: typeof import("@/server/db/schema").briefVersions;
let briefs: typeof import("@/server/db/schema").briefs;
let id: string;

const exportZip = async (query = "") => {
  const res = await m.exportRoute.GET(new Request(`http://localhost/export${query}`), { params: Promise.resolve({ id }) });
  expect(res.status).toBe(200);
  return JSZip.loadAsync(await res.arrayBuffer());
};
const text = async (zip: JSZip, name: string) => zip.file(name)!.async("string");
const appFiles = (zip: JSZip) => Object.keys(zip.files).filter((f) => /^app-messages\/.+\.txt$/.test(f)).sort();

beforeAll(async () => {
  run("migrate.ts");
  run("seed.ts");
  run("seed-demo.ts");
  db = (await import("@/server/db")).db;
  ({ briefVersions, briefs } = await import("@/server/db/schema"));
  m = {
    auth: await import("@/server/auth"),
    campaigns: await import("@/server/actions/campaigns"),
    copy: await import("@/server/actions/copy"),
    render: await import("@/server/actions/render"),
    exportRoute: await import("@/app/campaigns/[id]/export/route"),
  };
  expect(await m.auth.signIn("retention@nordsec.com", "demo1234")).not.toBeNull();
  id = (await m.campaigns.listCampaigns()).find((c) => c.name === "V-Renewal-AllChannels-26Q4-December-2y81.36")!.id;
}, 180_000);

describe("app messages in the export, translation wrapper on", () => {
  it("adds translation_id and tagged columns to the sheet", async () => {
    const zip = await exportZip();
    const [header, ...rows] = (await text(zip, "app-messages.csv")).trim().split("\r\n");
    expect(header).toBe("send,channel,variant,status,field,text,translation_id,tagged");
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      const cols = row.match(/("(?:[^"]|"")*"|[^,]*)(,|$)/g)!.map((c) => c.replace(/,$/, "").replace(/^"([\s\S]*)"$/, "$1").replace(/""/g, '"'));
      const [plain, idCol, tagged] = cols.slice(5, 8);
      expect(tagged).toBe(`{% translation ${idCol} %}${plain}{% endtranslation %}`);
    }
  });

  it("writes one paste-ready file per message, each field labelled and tagged", async () => {
    const zip = await exportZip();
    const files = appFiles(zip);
    expect(files).toContain("app-messages/main-push-all.txt");
    const content = await text(zip, "app-messages/main-slide_up-all.txt");
    expect(content).toContain("Body [main_slide_up_body]");
    expect(content).toContain("{% translation main_slide_up_body %}Renew early and keep your protection for two more years.{% endtranslation %}");
  });

  it("gives every translation id once across the campaign, emails included", async () => {
    const zip = await exportZip();
    const ids: string[] = [];
    for (const file of appFiles(zip))
      for (const m of (await text(zip, file)).matchAll(/\{% translation (\S+) %\}/g)) ids.push(m[1]);
    expect(ids.length).toBeGreaterThan(10);
    expect(new Set(ids).size).toBe(ids.length);

    const emailIds: string[] = [];
    for (const file of Object.keys(zip.files).filter((f) => f.endsWith(".html")))
      for (const m of (await text(zip, file)).matchAll(/\{% translation (\S+) %\}/g)) emailIds.push(m[1]);
    expect(emailIds.length).toBeGreaterThan(0);
    expect(ids.filter((i) => emailIds.includes(i))).toEqual([]);
  });

  it("names the files and the id style in the README", async () => {
    const readme = await text(await exportZip(), "README.txt");
    expect(readme).toContain("app-messages/  one file per message");
    expect(readme).toContain("translation_id and tagged");
  });
});

describe("the email templates download", () => {
  it("holds only the assembled email HTML, the same files the full export carries", async () => {
    const all = await exportZip();
    const only = await exportZip("?only=templates");
    const files = Object.keys(only.files).filter((f) => !only.files[f].dir).sort();
    expect(files.length).toBeGreaterThan(0);
    expect(files.every((f) => /^templates\/.+\.html$/.test(f))).toBe(true);
    expect(files).toEqual(Object.keys(all.files).filter((f) => /^templates\/.+\.html$/.test(f)).sort());
    for (const f of files) expect(await text(only, f)).toBe(await text(all, f));
  });

  it("is refused while an email failed validation, as the Braze upload is", async () => {
    const { renders } = await import("@/server/db/schema");
    const [latest] = await db.select().from(renders).where(eq(renders.campaignId, id)).orderBy(desc(sql`rowid`)).limit(1);
    await db.update(renders).set({ status: "failed" }).where(eq(renders.id, latest.id));
    const res = await m.exportRoute.GET(new Request("http://localhost/export?only=templates"), { params: Promise.resolve({ id }) });
    expect(res.status).toBe(409);
    expect(await res.text()).toMatch(/1 email\(s\) failed validation/);
    await db.update(renders).set({ status: latest.status }).where(eq(renders.id, latest.id));
  });
});

describe("app messages in the export, translation wrapper off", () => {
  it("is the plain sheet with no paste-ready files", async () => {
    // The details are locked once signed off, so the wrapper is switched off in the stored spec.
    const spec = (await m.copy.currentSpec(id))!;
    const brief = (await db.query.briefs.findFirst({ where: eq(briefs.campaignId, id) }))!;
    await db.update(briefVersions).set({ spec: { ...spec, translationWrapper: false } }).where(eq(briefVersions.id, brief.currentVersionId!));
    await m.render.assembleCampaign(id);
    const zip = await exportZip();
    expect((await text(zip, "app-messages.csv")).split("\r\n")[0]).toBe("send,channel,variant,status,field,text");
    expect(appFiles(zip)).toEqual([]);
    expect(await text(zip, "app-messages.csv")).not.toContain("translation");
    expect(await text(zip, "README.txt")).not.toContain("app-messages/");
  });
});
