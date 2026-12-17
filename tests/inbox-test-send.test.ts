import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { load } from "cheerio";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";

/**
 * The inbox test, through the app's own actions, on the demo seed's Output
 * campaign, against a fake Braze in memory. No network: fetch is replaced and
 * every request it sees is kept, so each test can say exactly what was sent.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-inbox-test-"));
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
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));

const tsx = path.join(process.cwd(), "node_modules/tsx/dist/cli.mjs");
const run = (script: string) => execFileSync(process.execPath, [tsx, `src/server/db/${script}`], { env, encoding: "utf8" });

type Mods = {
  db: typeof import("@/server/db").db;
  schema: typeof import("@/server/db/schema");
  auth: typeof import("@/server/auth");
  campaigns: typeof import("@/server/actions/campaigns");
  render: typeof import("@/server/actions/render");
  admin: typeof import("@/server/actions/admin");
  inbox: typeof import("@/server/actions/inbox-test");
  core: typeof import("@/server/braze/inbox-test");
  blocks: typeof import("@/server/braze/content-blocks");
  comments: typeof import("@/server/actions/comments");
  copy: typeof import("@/server/actions/copy");
};
let m: Mods;
let id: string;

const HOST = "rest.iad-07.braze.com";
const UPLOAD_KEY = "upload-key-111";
const SEND_KEY = "send-key-SECRET-222";
const PRICES = "{% assign price_1m-2y_basic = '$3.39' %}{% assign price_2y_basic = '$81.36' %}{% assign link_currency = '' %}";

type Call = { method: string; path: string; key: string; body: Record<string, unknown> | null };

/** A Braze workspace in memory: its users, content blocks and media library. */
const fake = {
  calls: [] as Call[],
  /** Email by external id; a user missing here is unknown to Braze. */
  users: new Map<string, string | null>(),
  missingBlocks: [] as string[],
  /** Decides the answer to the nth send (from 0); accepted by default. */
  onSend: null as null | ((n: number, call: Call, signal?: AbortSignal | null) => Promise<Response> | Response),
  sends: 0,
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

async function fakeFetch(input: string, init?: RequestInit): Promise<Response> {
  const url = new URL(input);
  const call: Call = {
    method: init?.method ?? "GET",
    path: url.pathname,
    key: String((init?.headers as Record<string, string> | undefined)?.authorization ?? "").replace(/^Bearer /, ""),
    body: typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null,
  };
  fake.calls.push(call);
  if (url.host !== HOST) return json({ message: "not braze" }, 404);
  switch (`${call.method} ${call.path}`) {
    case "GET /content_blocks/list":
      return json({
        content_blocks: blockNames.filter((n) => !fake.missingBlocks.includes(n)).map((name) => ({ content_block_id: `cb-${name}`, name })),
      });
    case "GET /content_blocks/info": {
      const name = (url.searchParams.get("content_block_id") ?? "").replace(/^cb-/, "");
      return json({ content: name === "Catalog_retention_p23" ? PRICES : `<!-- ${name} -->` });
    }
    case "POST /media_library/create":
      return json({ new_assets: [{ url: `https://braze-images.com/test/${fake.calls.length}.png` }] }, 201);
    case "POST /users/export/ids": {
      const ids = call.body!.external_ids as string[];
      return json({
        message: "success",
        users: ids.filter((i) => fake.users.has(i)).map((i) => ({ external_id: i, ...(fake.users.get(i) ? { email: fake.users.get(i) } : {}) })),
        invalid_user_ids: ids.filter((i) => !fake.users.has(i)),
      }, 201);
    }
    case "POST /messages/send": {
      const n = fake.sends++;
      if (fake.onSend) return fake.onSend(n, call, init?.signal);
      return json({ dispatch_id: `dispatch-${n}`, errors: [], message: "success" }, 201);
    }
  }
  return json({ message: `unexpected ${call.method} ${call.path}` }, 500);
}
let blockNames: string[] = [];

const inbox = (n: number) => ({ label: `Inbox ${n}`, externalId: `ext-${n}`, email: `inbox${n}@example.com` });
const sends = () => fake.calls.filter((c) => c.path === "/messages/send");

const signInAs = async (email: string, password = "[REDACTED]") => {
  cookieJar = new Map();
  expect(await m.auth.signIn(email, password)).not.toBeNull();
};
const asAdmin = () => signInAs("admin@nordsec.com", "changeme-now");

async function setInboxes(count: number) {
  await asAdmin();
  const rows = Array.from({ length: count }, (_, i) => inbox(i + 1));
  expect(await m.admin.updateBrazeTestUsers(rows)).toEqual({ ok: true });
  fake.users = new Map(rows.map((r) => [r.externalId, r.email]));
  await signInAs("dev@nordsec.com");
  return rows;
}

const view = async () => (await m.core.inboxTestView(id, { status: "OUTPUT", paused: false }, "developer"))!;
const mainEmail = async () => (await view()).emails.find((e) => e.label === "Main")!;

/** A test of the Main email; everything picked unless overridden. */
async function send(over: Partial<{ requestId: string; subjects: string[]; preheaders: string[]; externalIds: string[]; renderId: string }> = {}) {
  const email = await mainEmail();
  return m.inbox.sendInboxTest(id, {
    requestId: over.requestId ?? crypto.randomUUID(),
    renderId: over.renderId ?? email.renderId,
    subjects: over.subjects ?? email.subjects,
    preheaders: over.preheaders ?? email.preheaders,
    externalIds: over.externalIds ?? ["ext-1", "ext-2"],
  });
}

const mainCell = () =>
  m.db
    .select()
    .from(m.schema.contentItems)
    .where(and(eq(m.schema.contentItems.campaignId, id), eq(m.schema.contentItems.touchpointKey, "main"), eq(m.schema.contentItems.channel, "email")))
    .all()
    .find((i) => !i.variantKey.includes("pricing=dp"))!;
const rows = () => m.db.select().from(m.schema.inboxTestMessages).all();
const events = (type: string) => m.db.select().from(m.schema.events).where(eq(m.schema.events.type, type)).all();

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
    admin: await import("@/server/actions/admin"),
    inbox: await import("@/server/actions/inbox-test"),
    core: await import("@/server/braze/inbox-test"),
    blocks: await import("@/server/braze/content-blocks"),
    comments: await import("@/server/actions/comments"),
    copy: await import("@/server/actions/copy"),
  };
  await signInAs("dev@nordsec.com");
  id = (await m.campaigns.listCampaigns()).find((c) => c.name === "Renewal_EarlyRenewal-26Q4_LT")!.id;
  await m.render.assembleCampaign(id);
  blockNames = [...new Set((await m.render.rendersForCampaign(id)).flatMap((r) => m.blocks.blocksIn(r.html)))];
}, 180_000);

const SEND_ENV = {
  BRAZE_TEST_SEND: "send-enabled",
  BRAZE_TEST_SEND_API_KEY: SEND_KEY,
  BRAZE_TEST_SEND_REST_ENDPOINT: `https://${HOST}`,
  BRAZE_TEST_SEND_WORKSPACE_NAME: "braze uat ",
  BRAZE_TEST_SEND_APP_ID: "app-123",
  BRAZE_TEST_SEND_FROM: "Test <test@example.com>",
  BRAZE_TEST_SEND_REPLY_TO: "reply@example.com",
};

beforeEach(async () => {
  vi.stubEnv("BRAZE_API_KEY", UPLOAD_KEY);
  vi.stubEnv("BRAZE_REST_ENDPOINT", `https://${HOST}`);
  vi.stubEnv("BRAZE_WORKSPACE_NAME", "Braze UAT");
  for (const [k, v] of Object.entries(SEND_ENV)) vi.stubEnv(k, v);
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
  m.blocks.clearContentBlockCache();
  fake.calls = [];
  fake.onSend = null;
  fake.sends = 0;
  fake.missingBlocks = [];
  m.db.delete(m.schema.inboxTestRuns).run();
  await setInboxes(2);
  fake.calls = [];
});

afterEach(() => {
  // The key rules hold for every test: each key only reaches its own paths, and only Braze.
  for (const c of fake.calls) {
    expect(new URL(`https://${HOST}${c.path}`).host).toBe(HOST);
    const sending = c.path === "/messages/send" || c.path === "/users/export/ids";
    expect(c.key, `${c.method} ${c.path}`).toBe(sending ? SEND_KEY : UPLOAD_KEY);
  }
  for (const s of sends()) {
    const ids = s.body!.external_user_ids as string[];
    expect(ids).toHaveLength(1);
    expect(Object.keys(s.body!).sort()).toEqual(["external_user_ids", "messages"]);
    expect(Object.keys(s.body!.messages as object)).toEqual(["email"]);
    expect(Object.keys((s.body!.messages as { email: object }).email).sort()).toEqual(
      ["app_id", "body", "from", "plaintext_body", "reply_to", "subject"].sort(),
    );
  }
});

describe("switched off or not set up", () => {
  it("is off by default and makes no call at all", async () => {
    vi.stubEnv("BRAZE_TEST_SEND", "");
    const out = await send();
    expect(out).toEqual({ ok: false, message: expect.stringContaining("switched off") });
    expect(fake.calls).toEqual([]);
    expect((await view()).closed).toContain("switched off");
  });

  it.each(Object.keys(SEND_ENV).filter((k) => k !== "BRAZE_TEST_SEND"))("names %s when it is missing, and calls nothing", async (name) => {
    vi.stubEnv(name, "");
    const out = await send();
    expect(!out.ok && out.message).toContain(name);
    expect(fake.calls).toEqual([]);
  });

  it("never sends with the upload key: without its own key, no call", async () => {
    vi.stubEnv("BRAZE_TEST_SEND_API_KEY", "");
    await send();
    expect(fake.calls).toEqual([]);
  });

  it("refuses an endpoint that is not Braze's", async () => {
    vi.stubEnv("BRAZE_TEST_SEND_REST_ENDPOINT", "https://evil.example.com");
    const out = await send();
    expect(!out.ok && out.message).toContain("BRAZE_TEST_SEND_REST_ENDPOINT");
    expect(fake.calls).toEqual([]);
  });

  it("refuses when no upload workspace has the test's name, since UAT and production share a host", async () => {
    vi.stubEnv("BRAZE_TEST_SEND_WORKSPACE_NAME", "Braze production");
    const out = await send();
    expect(!out.ok && out.message).toContain("BRAZE_TEST_SEND_WORKSPACE_NAME");
    expect(fake.calls).toEqual([]);
  });
});

describe("the panel", () => {
  const panel = async () => {
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { InboxTestPanel } = await import("@/components/inbox-test-panel");
    return load(renderToStaticMarkup(createElement(InboxTestPanel, { campaignId: id, view: await view() })));
  };

  it("when off says why, with the send button disabled and nothing ticked", async () => {
    vi.stubEnv("BRAZE_TEST_SEND", "");
    const $ = await panel();
    expect($("section").text()).toContain("Optional. It never blocks the upload or the export.");
    expect($("section").text()).toContain("The inbox test is switched off.");
    const button = $("button").filter((_, b) => $(b).text() === "Send test");
    expect(button.attr("disabled")).toBeDefined();
    expect($("[role=checkbox][aria-checked=true], input[type=checkbox]:checked")).toHaveLength(0);
    expect($("[role=checkbox], input[type=checkbox]").length).toBeGreaterThan(0);
    expect(fake.calls).toEqual([]);
  });

  it("never says delivered, and shows accepted, failed and unknown as they are", async () => {
    fake.onSend = (n) => (n === 1 ? json({ message: "Bad address" }, 400) : n === 2 ? json({ message: "Oops" }, 500) : json({ message: "success", errors: [] }, 201));
    await send();
    const text = (await panel())("section").text();
    expect(text).toContain("Accepted by Braze");
    expect(text).toContain("Bad address");
    expect(text).toContain("It may have been sent.");
    expect(text).not.toMatch(/deliver/i);
  });
});

describe("who may", () => {
  it("lets only an admin change the test inboxes, and logs no address", async () => {
    await signInAs("retention@nordsec.com");
    await expect(m.admin.updateBrazeTestUsers([inbox(9)])).rejects.toThrow();
    await asAdmin();
    expect(await m.admin.updateBrazeTestUsers([inbox(1), { ...inbox(2), externalId: "ext-1" }])).toMatchObject({ ok: false });
    expect(await m.admin.updateBrazeTestUsers([{ ...inbox(1), email: "not an address" }])).toMatchObject({ ok: false });
    const logged = events("settings.updated").at(-1)!;
    expect(logged.payload).toEqual({ key: "brazeTestUsers" });
  });

  it("refuses a copywriter and a designer before any call", async () => {
    for (const who of ["copy@nordsec.com", "design@nordsec.com"]) {
      await signInAs(who);
      const out = await send();
      expect(out.ok).toBe(false);
    }
    expect(fake.calls).toEqual([]);
  });

  it("lets the requester and the developer record a placement, and nobody else", async () => {
    await send();
    const [message] = rows();
    await signInAs("copy@nordsec.com");
    expect(await m.inbox.recordPlacement(message.id, { placement: "spam", note: "" })).toMatchObject({ ok: false });
    await signInAs("retention@nordsec.com");
    expect(await m.inbox.recordPlacement(message.id, { placement: "promotions", note: "Tab 2" })).toEqual({ ok: true });
  });
});

describe("the inboxes", () => {
  it("refuses an inbox that is not on the list, and sends nothing", async () => {
    const out = await send({ externalIds: ["ext-1", "someone-else"] });
    expect(!out.ok && out.message).toContain("not on the list");
    expect(fake.calls).toEqual([]);
  });

  it("refuses a user Braze does not know, naming the inbox", async () => {
    fake.users.delete("ext-2");
    const out = await send();
    expect(!out.ok && out.message).toContain("Inbox 2 is not a user");
    expect(sends()).toEqual([]);
  });

  it("refuses a user with another email in Braze without showing that address", async () => {
    fake.users.set("ext-2", "a-customer@example.org");
    const out = await send();
    expect(!out.ok && out.message).toContain("Inbox 2 has a different email");
    expect(!out.ok && out.message).not.toContain("a-customer");
    expect(sends()).toEqual([]);
  });

  it("refuses a user with no email, and matches a known one ignoring case", async () => {
    fake.users.set("ext-1", "INBOX1@Example.com");
    fake.users.set("ext-2", null);
    const out = await send();
    expect(!out.ok && out.message).toBe(`Inbox 2 has no email in braze uat. Fix the test inboxes under Admin, Braze.`);
  });

  it("sends 60 and refuses 61, on the server, looking users up 50 at a time", async () => {
    await setInboxes(61);
    const ids = Array.from({ length: 61 }, (_, i) => `ext-${i + 1}`);
    const email = await mainEmail();
    const one = { subjects: email.subjects.slice(0, 1), preheaders: email.preheaders.slice(0, 1) };
    fake.calls = [];
    const over = await send({ ...one, externalIds: ids });
    expect(!over.ok && over.message).toContain("61 emails");
    expect(fake.calls).toEqual([]);
    const out = await send({ ...one, externalIds: ids.slice(0, 60) });
    expect(out.ok && out.run.messages.every((x) => x.state === "accepted")).toBe(true);
    expect(sends()).toHaveLength(60);
    expect(fake.calls.filter((c) => c.path === "/users/export/ids").map((c) => (c.body!.external_ids as string[]).length)).toEqual([50, 10]);
  });
});

describe("sending each message once", () => {
  it("saves the test and every message before the first send", async () => {
    let seen: Array<{ state: string }> = [];
    fake.onSend = (n) => {
      if (n === 0) seen = rows();
      return json({ message: "success", dispatch_id: "d", errors: [] }, 201);
    };
    const out = await send();
    expect(out.ok).toBe(true);
    const email = await mainEmail();
    expect(seen).toHaveLength(email.subjects.length * email.preheaders.length * 2);
    expect(seen.filter((s) => s.state === "sending")).toHaveLength(1);
    expect(seen.filter((s) => s.state === "queued")).toHaveLength(seen.length - 1);
    expect(events("braze.test_send_started")).not.toHaveLength(0);
  });

  it("the same request twice in a row sends each message once", async () => {
    const requestId = crypto.randomUUID();
    const first = await send({ requestId });
    const second = await send({ requestId });
    expect(first.ok && first.repeated).toBe(false);
    expect(second.ok && second.repeated).toBe(true);
    expect(sends()).toHaveLength(rows().length);
  });

  it("the same request twice at once sends each message once", async () => {
    const requestId = crypto.randomUUID();
    const both = await Promise.all([send({ requestId }), send({ requestId })]);
    expect(both.map((o) => o.ok)).toEqual([true, true]);
    expect(both.filter((o) => o.ok && o.repeated)).toHaveLength(1);
    expect(sends()).toHaveLength(rows().length);
    expect(new Set(sends().map((s) => JSON.stringify(s.body))).size).toBe(sends().length);
  });

  it("two requests at once make one test; the other is told one is being sent", async () => {
    const both = await Promise.all([send(), send()]);
    expect(both.filter((o) => o.ok)).toHaveLength(1);
    expect(both.find((o) => !o.ok)).toMatchObject({ message: expect.stringContaining("already being sent") });
    expect(m.db.select().from(m.schema.inboxTestRuns).all()).toHaveLength(1);
    expect(sends()).toHaveLength(rows().length);
  });

  it("a failure in the middle fails that one and sends the rest", async () => {
    fake.onSend = (n) => (n === 1 ? json({ message: "Invalid email" }, 400) : json({ message: "success", dispatch_id: `d${n}`, errors: [] }, 201));
    const out = await send();
    if (!out.ok) throw new Error(out.message);
    expect(out.run.messages.map((x) => x.state)).toEqual(["accepted", "failed", ...out.run.messages.slice(2).map(() => "accepted")]);
    expect(out.run.messages[1].reason).toContain("Invalid email");
    expect(sends()).toHaveLength(out.run.messages.length);
  });

  it("a timeout is unknown, is tried exactly once, and the ones after it are still sent", async () => {
    vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
      const c = new AbortController();
      setTimeout(() => c.abort(new DOMException("timed out", "TimeoutError")), 20);
      return c.signal;
    });
    fake.onSend = (n, _call, signal) =>
      n === 0
        ? new Promise((_resolve, reject) => signal!.addEventListener("abort", () => reject(signal!.reason)))
        : json({ message: "success", dispatch_id: `d${n}`, errors: [] }, 201);
    const out = await send();
    vi.mocked(AbortSignal.timeout).mockRestore();
    if (!out.ok) throw new Error(out.message);
    expect(out.run.messages[0]).toMatchObject({ state: "unknown", reason: expect.stringContaining("may have been sent") });
    expect(out.run.messages.slice(1).every((x) => x.state === "accepted")).toBe(true);
    expect(sends()).toHaveLength(out.run.messages.length);
  });

  it("a 5xx, a 429, a broken connection and an accepted answer with errors are told apart", async () => {
    fake.onSend = (n) =>
      [
        () => json({ message: "Internal error" }, 503),
        () => json({ message: "Rate limited" }, 429),
        () => Promise.reject(new TypeError("terminated")),
        () => json({ message: "success", errors: ["queued with problems"] }, 201),
      ][n]?.() ?? json({ message: "success", errors: [] }, 201);
    await setInboxes(4);
    const email = await mainEmail();
    fake.calls = [];
    const out = await send({ subjects: email.subjects.slice(0, 1), preheaders: email.preheaders.slice(0, 1), externalIds: ["ext-1", "ext-2", "ext-3", "ext-4"] });
    if (!out.ok) throw new Error(out.message);
    expect(out.run.messages.map((x) => x.state)).toEqual(["unknown", "failed", "unknown", "unknown"]);
  });

  it("keeps the sending key out of outcomes, events and rows, even when Braze repeats it", async () => {
    fake.onSend = () => json({ message: `Bad key ${SEND_KEY}` }, 401);
    const out = await send();
    const everything = JSON.stringify([out, m.db.select().from(m.schema.events).all(), rows(), m.db.select().from(m.schema.inboxTestRuns).all(), await view()]);
    expect(everything).not.toContain(SEND_KEY);
    expect(everything).not.toContain(UPLOAD_KEY);
    expect(out.ok && out.run.messages[0].reason).toContain("Bad key [key]");
  });

  it("an interrupted test is settled when read, and nothing is sent again", async () => {
    let stop: () => void = () => {};
    fake.onSend = (n) => (n === 0 ? new Promise<Response>((resolve) => (stop = () => resolve(json({ message: "success", errors: [] }, 201)))) : json({ message: "success", errors: [] }, 201));
    const pending = send();
    await vi.waitFor(() => expect(sends()).toHaveLength(1));
    // The app "stopped": the test went quiet three minutes ago.
    const old = new Date(Date.now() - 3 * 60_000);
    m.db.update(m.schema.inboxTestRuns).set({ createdAt: old }).run();
    m.db.update(m.schema.inboxTestMessages).set({ attemptedAt: old }).where(eq(m.schema.inboxTestMessages.state, "sending")).run();
    const settled = (await view()).runs[0];
    expect(settled.finished).toBe(true);
    expect(settled.messages[0]).toMatchObject({ state: "unknown", reason: expect.stringContaining("may have been sent") });
    expect(settled.messages.slice(1).every((x) => x.state === "failed" && x.reason!.includes("not sent"))).toBe(true);
    stop();
    await pending;
    expect(sends()).toHaveLength(1);
    expect(events("braze.test_send_finished").at(-1)!.payload).toMatchObject({ interrupted: true });
  });

  it("a test still sending is left alone when read", async () => {
    let stop: () => void = () => {};
    fake.onSend = (n) => (n === 0 ? new Promise<Response>((resolve) => (stop = () => resolve(json({ message: "success", errors: [] }, 201)))) : json({ message: "success", errors: [] }, 201));
    const pending = send();
    await vi.waitFor(() => expect(sends()).toHaveLength(1));
    expect((await view()).runs[0].finished).toBe(false);
    stop();
    const out = await pending;
    expect(out.ok && out.run.messages.every((x) => x.state === "accepted")).toBe(true);
  });
});

describe("the content checks", () => {
  it("refuses a content block the workspace lacks, before any send", async () => {
    fake.missingBlocks = [blockNames[0]];
    const out = await send();
    expect(!out.ok && out.message).toContain(blockNames[0]);
    expect(fake.calls.filter((c) => c.method === "POST")).toEqual([]);
  });

  it("refuses an email that changed after it was assembled", async () => {
    const before = await mainEmail();
    const { contentItems, contentVersions } = m.schema;
    const item = mainCell();
    const version = m.db.select().from(contentVersions).where(eq(contentVersions.id, item.currentVersionId!)).get()!;
    const { id: _id, ...rest } = version;
    const copy = m.db.insert(contentVersions).values({ ...rest, versionNo: version.versionNo + 100 }).returning().get();
    m.db.update(contentItems).set({ currentVersionId: copy.id }).where(eq(contentItems.id, item.id)).run();
    const out = await send({ renderId: before.renderId });
    m.db.update(contentItems).set({ currentVersionId: version.id }).where(eq(contentItems.id, item.id)).run();
    expect(!out.ok && out.message).toContain("changed after they were assembled");
    expect(fake.calls).toEqual([]);
  });

  it("refuses a combination that fails validation, naming it", async () => {
    const email = await mainEmail();
    const { contentItems, contentVersions } = m.schema;
    const item = mainCell();
    const version = m.db.select().from(contentVersions).where(eq(contentVersions.id, item.currentVersionId!)).get()!;
    const payload = structuredClone(version.payload) as { subjectOptions: Array<{ text: string }> };
    const long = "This subject runs on for far longer than any inbox shows it, which the guardrails refuse outright every time";
    const before = payload.subjectOptions[1].text;
    payload.subjectOptions[1].text = long;
    m.db.update(contentVersions).set({ payload: payload as never }).where(eq(contentVersions.id, version.id)).run();
    const out = await send({ subjects: [email.subjects[0], long] });
    payload.subjectOptions[1].text = before;
    m.db.update(contentVersions).set({ payload: payload as never }).where(eq(contentVersions.id, version.id)).run();
    expect(!out.ok && out.message).toContain(`“${long}”`);
    expect(!out.ok && out.message).toContain("fails validation");
    expect(sends()).toEqual([]);
  });

  it("names an image that is still not hosted after hosting", async () => {
    // A media library address recorded wrongly is reused as it stands, so the email would still point nowhere.
    const { assets, brazeImages } = m.schema;
    const { brazeConfig } = await import("@/server/braze/client");
    const workspace = (brazeConfig("uat") as { workspaceId: string }).workspaceId;
    const hero = m.db.select().from(assets).where(and(eq(assets.campaignId, id), eq(assets.kind, "hero"))).get()!;
    m.db.delete(brazeImages).where(eq(brazeImages.assetVersionId, hero.currentVersionId!)).run();
    m.db.insert(brazeImages).values({ campaignId: id, assetVersionId: hero.currentVersionId!, workspace, url: "http://plain-http.example.com/hero.png", uploadedAt: new Date() }).run();
    const out = await send();
    m.db.delete(brazeImages).where(eq(brazeImages.assetVersionId, hero.currentVersionId!)).run();
    expect(!out.ok && out.message).toContain("hero.png is not on a public https address");
    expect(sends()).toEqual([]);
  });
});

describe("what each email holds", () => {
  const strip = (html: string) =>
    html
      .replace(/<title>[\s\S]*?<\/title>/, "<title></title>")
      .replace(/<div style="display: none; max-height: 0[^"]*">[\s\S]*?<\/div>/, "<div preheader></div>")
      .replace(/src="https:\/\/[^"]*"/g, 'src=""');

  it("is the assembled email with its own subject, title and one preheader, for every kit", async () => {
    const { KITS } = await import("@/server/templates/kits");
    const { contentItems, contentVersions, workstreams, campaigns } = m.schema;
    const workstreamId = m.db.select().from(campaigns).where(eq(campaigns.id, id)).get()!.workstreamId!;
    const kitBefore = m.db.select().from(workstreams).where(eq(workstreams.id, workstreamId)).get()!.templateKit;
    // A second variant of the Main send gives the send a second preheader to pair with.
    const main = m.db.select().from(contentItems).where(and(eq(contentItems.campaignId, id), eq(contentItems.touchpointKey, "main"), eq(contentItems.channel, "email"))).all();
    const mainCell = main.find((i) => !i.variantKey.includes("pricing=dp"))!;
    const version = m.db.select().from(contentVersions).where(eq(contentVersions.id, mainCell.currentVersionId!)).get()!;
    const { id: _i, ...item } = mainCell;
    const b = m.db.insert(contentItems).values({ ...item, variantKey: `${mainCell.variantKey}|variant=b`.replace(/^-\|/, "") }).returning().get();
    const payload = structuredClone(version.payload) as { preheader: { text: string } };
    payload.preheader.text = "A second preheader for variant B.";
    const { id: _v, ...v } = version;
    const bv = m.db.insert(contentVersions).values({ ...v, contentItemId: b.id, payload: payload as never }).returning().get();
    m.db.update(contentItems).set({ currentVersionId: bv.id }).where(eq(contentItems.id, b.id)).run();

    try {
      for (const kit of Object.keys(KITS)) {
        m.db.update(workstreams).set({ templateKit: kit as never }).where(eq(workstreams.id, workstreamId)).run();
        await m.render.assembleCampaign(id);
        const renders = await m.render.rendersForCampaign(id);
        blockNames = [...new Set([...blockNames, ...renders.flatMap((r) => m.blocks.blocksIn(r.html))])];
        const email = (await view()).emails.find((e) => e.label.startsWith("Main") && e.preheaders.length === 2)!;
        expect(email, kit).toBeDefined();
        const render = renders.find((r) => r.id === email.renderId)!;
        const copiesBefore = m.db.select().from(contentVersions).all().length;
        const rendersBefore = renders.map((r) => r.id).sort();
        fake.calls = [];
        m.db.delete(m.schema.inboxTestRuns).run();

        const out = await send({ renderId: email.renderId, externalIds: ["ext-1"] });
        if (!out.ok) throw new Error(`${kit}: ${out.message}`);
        expect(sends(), kit).toHaveLength(email.subjects.length * 2);
        for (const [i, s] of sends().entries()) {
          const message = out.run.messages[i];
          const sent = (s.body!.messages as { email: { subject: string; body: string; plaintext_body: string } }).email;
          const $ = load(sent.body);
          expect(sent.subject, kit).toContain(message.subject);
          expect($("title").text(), kit).toContain(message.subject);
          const hidden = $("div").filter((_, el) => /display:\s*none;\s*max-height:\s*0/.test($(el).attr("style") ?? ""));
          expect(hidden, kit).toHaveLength(1);
          expect(hidden.text(), kit).toContain(message.preheader);
          expect(strip(sent.body), kit).toBe(strip(render.html));
          expect(sent.body, kit).toContain("{{content_blocks.${");
          expect(sent.body.split("{{").length, kit).toBe(render.html.split("{{").length);
          expect(sent.plaintext_body, kit).toBe(render.plainText);
        }
        expect(m.db.select().from(contentVersions).all(), kit).toHaveLength(copiesBefore);
        expect((await m.render.rendersForCampaign(id)).map((r) => r.id).sort(), kit).toEqual(rendersBefore);
      }
    } finally {
      m.db.update(workstreams).set({ templateKit: kitBefore }).where(eq(workstreams.id, workstreamId)).run();
      m.db.delete(contentItems).where(eq(contentItems.id, b.id)).run();
      await m.render.assembleCampaign(id);
    }
  });

  it("offers each email the pairs inbox-test.csv lists for it", async () => {
    const { inboxTestCsv } = await import("@/server/export/inbox-test");
    const v = await view();
    const csv = inboxTestCsv(
      v.emails.map((e) => ({ sendKey: e.label, send: e.label, variant: "", subjects: e.subjects, preheader: e.preheaders[0] })),
    );
    const res = await (await import("@/app/campaigns/[id]/export/route")).GET(new Request(`http://x/campaigns/${id}/export`), {
      params: Promise.resolve({ id }),
    });
    const JSZip = (await import("jszip")).default;
    const exported = await (await JSZip.loadAsync(await res.arrayBuffer())).file("inbox-test.csv")!.async("string");
    const pairs = (text: string) => text.trim().split("\r\n").slice(1).map((l) => l.split(",").slice(2).join(",")).sort();
    expect(pairs(csv)).toEqual(pairs(exported));
  });
});

describe("results", () => {
  it("keeps a placement and its note, by whom, for accepted and unknown only", async () => {
    fake.onSend = (n) => (n === 1 ? json({ message: "bad" }, 400) : json({ message: "success", errors: [] }, 201));
    const out = await send();
    if (!out.ok) throw new Error(out.message);
    const logged = events("braze.test_placement_recorded").length;
    const [accepted, failed] = out.run.messages;
    expect(await m.inbox.recordPlacement(accepted.id, { placement: "promotions", note: "Under Deals" })).toEqual({ ok: true });
    expect(await m.inbox.recordPlacement(failed.id, { placement: "spam", note: "" })).toMatchObject({ ok: false });
    const fresh = (await view()).runs[0].messages[0];
    expect(fresh).toMatchObject({ placement: "promotions", note: "Under Deals", placedBy: expect.any(String) });
    expect(events("braze.test_placement_recorded")).toHaveLength(logged + 1);
  });
});

describe("use this subject", () => {
  const other = async () => {
    const v = await view();
    const email = v.emails.find((e) => e.label === "Main")!;
    const run = await send({ renderId: email.renderId, externalIds: ["ext-1"] });
    if (!run.ok) throw new Error(run.message);
    const itemId = run.run.contentItemId;
    return { itemId, subject: email.subjects.find((s) => s !== v.chosen[itemId])! };
  };
  const status = () => m.db.select().from(m.schema.campaigns).where(eq(m.schema.campaigns.id, id)).get()!.status;
  const backToOutput = async () => {
    await asAdmin();
    for (const c of await m.comments.commentsForCampaign(id)) if (!c.resolvedAt) await m.comments.resolveComment(c.id);
    await m.campaigns.moveCampaign(id, "OUTPUT");
    await signInAs("dev@nordsec.com");
    await m.render.assembleCampaign(id);
  };

  it("is refused for the developer, who can't reopen the copy", async () => {
    const { itemId, subject } = await other();
    const out = await m.inbox.useTestedSubject(id, itemId, subject);
    expect(out).toEqual({ ok: false, message: expect.stringContaining("Ask the requester to use “Reopen the copy”") });
    expect(status()).toBe("OUTPUT");
  });

  it("changes nothing for the subject already picked, and refuses one no longer in the copy", async () => {
    const { itemId } = await other();
    await asAdmin();
    const chosen = (await view()).chosen[itemId];
    expect(await m.inbox.useTestedSubject(id, itemId, chosen)).toMatchObject({ ok: true, message: expect.stringContaining("already") });
    expect(await m.inbox.useTestedSubject(id, itemId, "Not an option")).toMatchObject({ ok: false });
    expect(status()).toBe("OUTPUT");
  });

  it("for an admin reopens the copy and picks it, and the email then reads as out of date", async () => {
    const { itemId, subject } = await other();
    await asAdmin();
    const out = await m.inbox.useTestedSubject(id, itemId, subject);
    expect(out).toMatchObject({ ok: true, message: expect.stringContaining("is now the subject") });
    expect(status()).toBe("COPY_REVIEW");
    expect((await view()).chosen[itemId]).toBe(subject);
    expect((await m.render.rendersForCampaign(id)).find((r) => r.contentItemId === itemId)!.current).toBe(false);
    await backToOutput();
  });

  it("for the requester reopens the copy and asks the copy editor in a comment that holds the sign-off", async () => {
    const { itemId, subject } = await other();
    await signInAs("retention@nordsec.com");
    const out = await m.inbox.useTestedSubject(id, itemId, subject);
    expect(out).toMatchObject({ ok: true, message: expect.stringContaining("comment asks the copy editor") });
    expect(status()).toBe("COPY_REVIEW");
    const open = (await m.comments.commentsForCampaign(id)).filter((c) => !c.resolvedAt && c.contentItemId === itemId);
    expect(open).toHaveLength(1);
    expect(open[0].fieldPath).toMatch(/^subjectOptions\.\d$/);
    expect(open[0].body).toContain(subject);
    expect(await m.inbox.useTestedSubject(id, itemId, subject)).toMatchObject({ ok: true, message: expect.stringContaining("already has a comment") });
    await signInAs("copy@nordsec.com");
    expect(await m.campaigns.tryMoveCampaign(id, "OUTPUT")).toMatchObject({ ok: false });
    await backToOutput();
  });
});
