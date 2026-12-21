import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

/**
 * The real Operator client and its sign-in, against a made-up Braze MCP
 * server and sign-in server held in memory. This proves the app's side of
 * the protocol as the MCP and OAuth specs describe it; whether Braze's
 * server behaves the same is what the work machine has to show.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-operator-mcp-"));
process.env.DATA_DIR = dir;
process.env.DATABASE_PATH = path.join(dir, "test.db");

const MCP = "https://mcp.braze.eu/mcp";
const AUTH = "https://auth.braze.eu";
const REDIRECT = "https://cf.example.com/api/braze/operator/callback";

const server = {
  verifierFor: new Map<string, string>(),
  issued: 0,
  valid: new Set<string>(),
  refreshRefused: false,
  sendSays: null as string | null,
  promptParam: "prompt",
  looks: 0,
  calls: [] as Array<{ name: string; args: Record<string, string> }>,
  registered: [] as unknown[],
};

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const sse = (body: unknown) => new Response(`event: message\ndata: ${JSON.stringify(body)}\n\n`, { status: 200, headers: { "content-type": "text/event-stream" } });

async function fakeBraze(input: string, init?: RequestInit): Promise<Response> {
  const url = new URL(input);
  const where = `${init?.method ?? "GET"} ${url.origin}${url.pathname}`;
  if (where === "GET https://mcp.braze.eu/.well-known/oauth-protected-resource/mcp")
    return json({ resource: MCP, authorization_servers: [AUTH], scopes_supported: ["mcp:tools"] });
  if (where === `GET ${AUTH}/.well-known/oauth-authorization-server`)
    return json({ authorization_endpoint: `${AUTH}/authorize`, token_endpoint: `${AUTH}/token`, registration_endpoint: `${AUTH}/register` });
  if (where === `POST ${AUTH}/register`) {
    server.registered.push(JSON.parse(String(init?.body)));
    return json({ client_id: "cf-client" }, 201);
  }
  if (where === `POST ${AUTH}/token`) {
    const form = new URLSearchParams(String(init?.body));
    if (form.get("resource") !== MCP || form.get("client_id") !== "cf-client") return json({ error: "invalid_request" }, 400);
    if (form.get("grant_type") === "authorization_code") {
      const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
      if (server.verifierFor.get(form.get("code") ?? "") !== challenge) return json({ error: "invalid_grant" }, 400);
    } else if (server.refreshRefused || form.get("refresh_token") !== `r${server.issued}`) return json({ error: "invalid_grant" }, 400);
    const n = ++server.issued;
    server.valid = new Set([`a${n}`]);
    return json({ access_token: `a${n}`, refresh_token: `r${n}`, expires_in: 3600, token_type: "Bearer" });
  }
  if (where === `POST ${MCP}`) {
    const token = String((init?.headers as Record<string, string>).authorization).replace("Bearer ", "");
    if (!server.valid.has(token)) return new Response("unauthorized", { status: 401 });
    const rpc = JSON.parse(String(init?.body)) as { id?: number; method: string; params: { name?: string; arguments?: Record<string, string> } };
    const reply = (result: unknown) => sse({ jsonrpc: "2.0", id: rpc.id, result });
    switch (rpc.method) {
      case "initialize":
        return json({ jsonrpc: "2.0", id: rpc.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} } } }, 200, { "mcp-session-id": "s-1" });
      case "notifications/initialized":
        return new Response(null, { status: 202 });
      case "tools/list":
        return reply({
          tools: [
            { name: "send_operator_prompt", inputSchema: { properties: { app_group_id: { type: "string" }, [server.promptParam]: { type: "string" } }, required: ["app_group_id", server.promptParam] } },
            { name: "get_operator_result", inputSchema: { properties: { app_group_id: { type: "string" }, job_id: { type: "string" } }, required: ["job_id"] } },
            { name: "cancel_operator_job", inputSchema: { properties: { job_id: { type: "string" } }, required: ["job_id"] } },
            { name: "get_canvas_list", inputSchema: { properties: {} } },
          ],
        });
      case "tools/call": {
        server.calls.push({ name: rpc.params.name!, args: rpc.params.arguments ?? {} });
        if (rpc.params.name === "send_operator_prompt")
          return server.sendSays
            ? reply({ isError: true, content: [{ type: "text", text: server.sendSays }] })
            : reply({ content: [{ type: "text", text: "Submitted." }], structuredContent: { job_id: "op-77" } });
        if (rpc.params.name === "get_operator_result")
          return ++server.looks < 2
            ? reply({ content: [{ type: "text", text: "Status: running. Adding the Message steps." }] })
            : reply({ content: [{ type: "text", text: JSON.stringify({ status: "completed", result: "Saved the Canvas as a draft." }) }] });
        return reply({ content: [{ type: "text", text: "Cancelled." }] });
      }
    }
  }
  return json({ message: `unexpected ${where}` }, 500);
}

let signin: typeof import("@/server/braze/operator-signin");
let mcp: typeof import("@/server/braze/operator-mcp");
let db: typeof import("@/server/db").db;
let schema: typeof import("@/server/db/schema");
let adminId = "";

beforeAll(async () => {
  const dbMod = await import("@/server/db");
  const { migrate } = await import("drizzle-orm/better-sqlite3/migrator");
  migrate(dbMod.db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  db = dbMod.db;
  schema = await import("@/server/db/schema");
  const [u] = await db.insert(schema.users).values({ email: "admin@op.test", name: "Admin", role: "admin", passwordHash: "x" }).returning();
  adminId = u.id;
  signin = await import("@/server/braze/operator-signin");
  mcp = await import("@/server/braze/operator-mcp");
});

beforeEach(() => {
  vi.stubEnv("BRAZE_REST_ENDPOINT", "https://rest.fra-02.braze.eu");
  vi.stubEnv("BRAZE_MCP_URL", "");
  vi.stubEnv("BRAZE_OPERATOR_SECRET", "a-long-enough-secret-for-the-tests-0123456789");
  vi.stubEnv("BRAZE_OPERATOR_REDIRECT_URL", REDIRECT);
  vi.stubGlobal("fetch", vi.fn(fakeBraze));
  Object.assign(server, { refreshRefused: false, sendSays: null, promptParam: "prompt", looks: 0, calls: [] });
});

/** Signs in as the browser would: follow the address, let Braze "approve", come back with the code. */
async function signInThroughBraze() {
  const out = await signin.startSignIn(adminId);
  if ("error" in out) throw new Error(out.error);
  const url = new URL(out.url);
  const code = `code-${server.verifierFor.size + 1}`;
  server.verifierFor.set(code, url.searchParams.get("code_challenge")!);
  return { url, done: await signin.finishSignIn(new URLSearchParams({ code, state: url.searchParams.get("state")! }), adminId) };
}

describe("signing the app in to Braze's MCP server", () => {
  it("picks the server by the workspace's region, and takes only Braze's two", () => {
    expect(signin.mcpUrl()).toBe(MCP);
    vi.stubEnv("BRAZE_REST_ENDPOINT", "https://rest.iad-03.braze.com");
    expect(signin.mcpUrl()).toBe("https://mcp.braze.com/mcp");
    vi.stubEnv("BRAZE_MCP_URL", "https://evil.example/mcp");
    expect(signin.mcpUrl()).toEqual({ error: expect.stringContaining("must be https://mcp.braze.com/mcp") });
  });

  it("refuses to start without a secret to store the tokens under", async () => {
    vi.stubEnv("BRAZE_OPERATOR_SECRET", "short");
    expect(await signin.startSignIn(adminId)).toEqual({ error: expect.stringContaining("BRAZE_OPERATOR_SECRET") });
    expect(await signin.signInStatus()).toMatchObject({ signedIn: false });
  });

  it("registers once, signs in with PKCE for the MCP server, and keeps the tokens encrypted", async () => {
    const { url, done } = await signInThroughBraze();
    expect(done).toEqual({ ok: true });
    expect(url.origin + url.pathname).toBe(`${AUTH}/authorize`);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      response_type: "code",
      client_id: "cf-client",
      redirect_uri: REDIRECT,
      code_challenge_method: "S256",
      resource: MCP,
      scope: "mcp:tools",
    });
    expect(server.registered).toEqual([expect.objectContaining({ redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" })]);
    expect(await signin.signInStatus()).toMatchObject({ signedIn: true, problem: null });
    const row = await db.query.settings.findFirst({ where: eq(schema.settings.key, "brazeOperatorSignIn") });
    expect(JSON.stringify(row?.value)).not.toMatch(/"a1"|"r1"|cf-client/);
    expect(await signin.accessToken()).toEqual({ token: "a1", mcpUrl: MCP });
  });

  it("refuses a return it did not start", async () => {
    expect(await signin.finishSignIn(new URLSearchParams({ code: "x", state: "forged" }), adminId)).toEqual({ error: expect.stringContaining("not started here") });
  });
});

describe("the Operator tools over MCP", () => {
  it("sends, polls and cancels, filling each tool's parameters by name", async () => {
    await signInThroughBraze();
    const client = await mcp.mcpOperator("ws-uat");
    if ("error" in client) throw new Error(client.error);
    expect(await client.send("Build the Canvas.")).toEqual({ ok: true, jobId: "op-77" });
    expect(server.calls[0]).toEqual({ name: "send_operator_prompt", args: { app_group_id: "ws-uat", prompt: "Build the Canvas." } });
    expect(await client.result("op-77")).toEqual({ ok: true, state: "running", reply: "Status: running. Adding the Message steps." });
    expect(await client.result("op-77")).toEqual({ ok: true, state: "finished", reply: "Saved the Canvas as a draft." });
    expect(await client.cancel("op-77")).toEqual({ ok: true });
    expect(server.calls.map((c) => c.args.job_id ?? null)).toEqual([null, "op-77", "op-77", "op-77"]);
  });

  it("renews a refused token once, then carries on", async () => {
    await signInThroughBraze();
    const client = await mcp.mcpOperator("ws-uat");
    if ("error" in client) throw new Error(client.error);
    // Braze ends the access token before it said it would; the refresh issues one it accepts.
    server.valid = new Set();
    const before = server.issued;
    expect(await client.send("Again.")).toEqual({ ok: true, jobId: "op-77" });
    expect(server.issued).toBe(before + 1);
    expect(await signin.accessToken()).toEqual({ token: `a${before + 1}`, mcpUrl: MCP });
  });

  it("says a new sign-in is needed when Braze will not renew it", async () => {
    await signInThroughBraze();
    const client = await mcp.mcpOperator("ws-uat");
    if ("error" in client) throw new Error(client.error);
    server.valid = new Set();
    server.refreshRefused = true;
    expect(await client.send("Again.")).toMatchObject({ ok: false, kind: "signin", message: expect.stringContaining("signs the app in again") });
    expect(await signin.signInStatus()).toMatchObject({ signedIn: false, problem: expect.stringContaining("would not renew") });
    expect(await mcp.mcpOperator("ws-uat")).toEqual({ error: expect.stringContaining("would not renew") });
  });

  it("reads Braze's refusal at the daily limit as the limit", async () => {
    await signInThroughBraze();
    const client = await mcp.mcpOperator("ws-uat");
    if ("error" in client) throw new Error(client.error);
    server.sendSays = "Your company has reached its daily Operator cost cap.";
    expect(await client.send("Build.")).toEqual({ ok: false, kind: "limit", message: "Your company has reached its daily Operator cost cap." });
  });

  it("stops, naming it, at a required parameter it cannot fill", async () => {
    await signInThroughBraze();
    server.promptParam = "natural_language_brief_v2";
    const client = await mcp.mcpOperator("ws-uat");
    if ("error" in client) throw new Error(client.error);
    expect(await client.send("Build.")).toEqual({
      ok: false,
      kind: "refused",
      message: "send_operator_prompt asks for natural_language_brief_v2, which this app does not know how to fill.",
    });
    expect(server.calls).toEqual([]);
  });
});
