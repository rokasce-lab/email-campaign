import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { walkFields } from "@/lib/schemas/copy";

/**
 * The per-line Edit on the send view. Two people open the same email; each
 * edits a different line. The second save must keep the first person's line,
 * and must not claim it as the second person's.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-save-line-"));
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
};
let m: Mods;
let id: string;

const signInAs = async (email: string) => {
  cookieJar = new Map();
  expect(await m.auth.signIn(email, "demo1234")).not.toBeNull();
};

const email = async (itemId?: string) =>
  (await m.copy.itemsForCampaign(id)).find((i) => (itemId ? i.id === itemId : i.channel === "email" && i.currentVersionId))!;
const fieldAt = (payload: unknown, p: string) =>
  walkFields(payload as never).find((f) => f.path === p)!.field;

beforeAll(async () => {
  run("migrate.ts");
  run("seed.ts");
  run("seed-demo.ts");
  m = {
    auth: await import("@/server/auth"),
    campaigns: await import("@/server/actions/campaigns"),
    copy: await import("@/server/actions/copy"),
  };
  await signInAs("copy@nordsec.com");
  id = (await m.campaigns.listCampaigns()).find((c) => c.status === "COPY_REVIEW")!.id;
}, 180_000);

describe("editing one line of an email", () => {
  it("keeps a line someone else saved since the page loaded, and leaves every other line as stored", async () => {
    await signInAs("copy@nordsec.com");
    const opened = await email();
    const shown = opened.currentVersionId!;

    await m.copy.saveCopyLine({ contentItemId: opened.id, versionId: shown, path: "preheader", text: "A pre-header the first person typed" });
    await m.copy.saveCopyLine({ contentItemId: opened.id, versionId: shown, path: "header", text: "A header the second person typed" });

    const after = (await email(opened.id)).version!.payload;
    expect(fieldAt(after, "preheader").text).toBe("A pre-header the first person typed");
    expect(fieldAt(after, "header").text).toBe("A header the second person typed");
    expect(fieldAt(after, "body.opening")).toEqual(fieldAt(opened.version!.payload, "body.opening"));
  });

  it("refuses to save over a line that changed since the page loaded", async () => {
    const opened = await email();
    const shown = opened.currentVersionId!;
    await m.copy.saveCopyLine({ contentItemId: opened.id, versionId: shown, path: "body.opening", text: "An opening saved first" });
    await expect(
      m.copy.saveCopyLine({ contentItemId: opened.id, versionId: shown, path: "body.opening", text: "An opening from a stale page" }),
    ).rejects.toThrow(/changed since you opened it/);
    expect(fieldAt((await email(opened.id)).version!.payload, "body.opening").text).toBe("An opening saved first");
  });

  it("refuses a version the email never had", async () => {
    const opened = await email();
    await expect(
      m.copy.saveCopyLine({ contentItemId: opened.id, versionId: "not-a-version", path: "preheader", text: "x" }),
    ).rejects.toThrow(/reload/i);
  });
});
