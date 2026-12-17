import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { changeRequests, STATUS_LABEL } from "@/components/copy-items";

/**
 * "Needs changes" without a reason left the requester guessing. The status and
 * its reason are one write, and the reason is read back for the send list, the
 * send header and the progress card. Runs on the demo seed through the app's
 * own actions.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-changes-requested-"));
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
  db: typeof import("@/server/db").db;
  schema: typeof import("@/server/db/schema");
};
let m: Mods;
let id: string;

const signInAs = async (email: string) => {
  cookieJar = new Map();
  expect(await m.auth.signIn(email, "demo1234")).not.toBeNull();
};

const firstWithCopy = async () => (await m.copy.itemsForCampaign(id)).find((i) => i.currentVersionId)!;

beforeAll(async () => {
  run("migrate.ts");
  run("seed.ts");
  run("seed-demo.ts");
  m = {
    auth: await import("@/server/auth"),
    campaigns: await import("@/server/actions/campaigns"),
    copy: await import("@/server/actions/copy"),
    comments: await import("@/server/actions/comments"),
    db: (await import("@/server/db")).db,
    schema: await import("@/server/db/schema"),
  };
  await signInAs("copy@nordsec.com");
  id = (await m.campaigns.listCampaigns()).find((c) => c.status === "COPY_REVIEW")!.id;
}, 180_000);

describe("asking for changes", () => {
  it("refuses a request with no reason, and leaves the status alone", async () => {
    const item = await firstWithCopy();
    const before = item.status;
    await expect(m.copy.setItemStatus(item.id, "changes_requested")).rejects.toThrow(/Say what should change/);
    await expect(
      m.copy.setItemStatus(item.id, "changes_requested", { body: "   ", fieldPath: null, versionId: item.currentVersionId! }),
    ).rejects.toThrow(/Say what should change/);
    expect((await firstWithCopy()).status).toBe(before);
    expect((await m.comments.commentsForCampaign(id)).filter((c) => c.contentItemId === item.id && !c.resolvedAt)).toEqual(
      [],
    );
  });

  it("stores the reason as an open comment on the line it names, and shows it to the requester", async () => {
    const item = await firstWithCopy();
    await m.copy.setItemStatus(item.id, "changes_requested", {
      body: "  The offer line must name the renewal price.  ",
      fieldPath: "body.offerLine",
      versionId: item.currentVersionId!,
    });

    const after = (await m.copy.itemsForCampaign(id)).find((i) => i.id === item.id)!;
    expect(after.status).toBe("changes_requested");
    const comment = (await m.comments.commentsForCampaign(id)).find((c) => c.contentItemId === item.id && !c.resolvedAt)!;
    expect(comment).toMatchObject({
      body: "The offer line must name the renewal price.",
      fieldPath: "body.offerLine",
      blocking: true,
      current: true,
    });

    await signInAs("retention@nordsec.com");
    const views = (await m.copy.itemsForCampaign(id)).map((i) => ({
      id: i.id,
      channel: i.channel,
      touchpointName: i.touchpointKey,
      variantLabel: "",
      status: i.status,
    }));
    const requests = changeRequests(views as never, await m.comments.commentsForCampaign(id));
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      itemId: item.id,
      fieldPath: "body.offerLine",
      body: "The offer line must name the renewal price.",
    });
    expect(requests[0].authorName).not.toBe("");
    expect(STATUS_LABEL.changes_requested).toBe("Needs changes");
  });

  it("asks about the whole item when no line is picked", async () => {
    await signInAs("copy@nordsec.com");
    const item = (await m.copy.itemsForCampaign(id)).find((i) => i.currentVersionId && i.status !== "changes_requested")!;
    await m.copy.setItemStatus(item.id, "changes_requested", { body: "Too long overall.", fieldPath: null, versionId: item.currentVersionId! });
    const comment = (await m.comments.commentsForCampaign(id)).find(
      (c) => c.contentItemId === item.id && c.body === "Too long overall.",
    )!;
    expect(comment.fieldPath).toBeNull();
    const created = m.db.select().from(m.schema.events).all().filter((e) => e.type === "comment.created");
    expect(created.map((e) => (e.payload as { commentId: string }).commentId)).toContain(comment.id);
  });

  it("refuses a line the email does not have, and leaves the status alone", async () => {
    await signInAs("copy@nordsec.com");
    const item = await firstWithCopy();
    await expect(
      m.copy.setItemStatus(item.id, "changes_requested", { body: "Fix it.", fieldPath: "__proto__", versionId: item.currentVersionId! }),
    ).rejects.toThrow(/line/);
    expect((await m.copy.itemsForCampaign(id)).find((i) => i.id === item.id)!.status).toBe(item.status);
  });

  it("refuses a request about a version that is no longer the current one", async () => {
    await signInAs("copy@nordsec.com");
    const item = await firstWithCopy();
    await expect(
      m.copy.setItemStatus(item.id, "changes_requested", { body: "Fix it.", fieldPath: null, versionId: "an-older-version" }),
    ).rejects.toThrow(/reload/i);
    expect((await m.copy.itemsForCampaign(id)).find((i) => i.id === item.id)!.status).toBe(item.status);
  });
});

describe("setting statuses", () => {
  it("refuses a status outside the item statuses", async () => {
    await signInAs("copy@nordsec.com");
    const item = await firstWithCopy();
    await expect(m.copy.setItemStatus(item.id, "shipped" as never)).rejects.toThrow();
    expect((await firstWithCopy()).status).toBe(item.status);
  });

  it("refuses 'needs changes' in bulk, since each one needs its reason", async () => {
    await signInAs("copy@nordsec.com");
    const item = await firstWithCopy();
    await m.copy.setItemStatus(item.id, "in_review");
    await expect(m.copy.setItemStatuses([item.id], "changes_requested" as never)).rejects.toThrow();
    expect((await m.copy.itemsForCampaign(id)).find((i) => i.id === item.id)!.status).toBe("in_review");
  });
});
