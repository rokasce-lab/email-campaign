import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "@/server/db";
import { settings } from "@/server/db/schema";

/**
 * The app's sign-in to Braze's hosted MCP server, and the tokens it keeps.
 * Everything about sign-in is in this one module, so it can be replaced
 * whole if a server cannot sign in this way.
 *
 * Braze's MCP server takes no API key: a client registers itself (Dynamic
 * Client Registration, or a Client ID Metadata Document) and a Braze
 * dashboard user signs in through the browser with OAuth, after a company
 * admin has turned on MCP OAuth access and approved the client's redirect
 * URI. The client then acts with that user's permissions. Here the user is a
 * dedicated Braze user with only the permissions the build needs; an admin
 * of this app signs it in once, from the Braze panel at Output, and the
 * tokens are refreshed without anyone present until Braze asks for a new
 * sign-in.
 *
 * What this follows is the MCP authorization spec (OAuth 2.1 with PKCE,
 * discovery through the server's protected-resource metadata, the resource
 * indicator). Braze documents that its server uses OAuth with registration
 * and approved redirect URIs; it does not document token lifetimes, whether
 * a refresh token is issued to a custom client, or how often a new sign-in
 * is needed. None of this has run against Braze yet.
 *
 * The registration and the tokens are stored in one settings row, encrypted
 * with BRAZE_OPERATOR_SECRET, so a copy of the database alone does not carry
 * a usable Braze session.
 */

const KEY = "brazeOperatorSignIn";
const MCP_HOSTS = new Set(["mcp.braze.com", "mcp.braze.eu"]);
const PENDING_MS = 10 * 60_000;
/** Refresh this long before Braze says the access token ends. */
const EARLY_MS = 60_000;

type Server = { authorize: string; token: string; register: string | null; resource: string; scope: string | null };
type Stored = {
  mcpUrl: string;
  server: Server;
  client: { id: string; secret: string | null; redirectUri: string };
  tokens: { access: string; refresh: string | null; expiresAt: number | null } | null;
  /** The sign-in someone started and has not finished. */
  pending: { state: string; verifier: string; at: number } | null;
  signedInAt: number | null;
  /** Why the last refresh failed, when it did: someone must sign in again. */
  lost: string | null;
};

/** The hosted server for the workspace's region, or BRAZE_MCP_URL when it names one of Braze's two. */
export function mcpUrl(): string | { error: string } {
  const set = process.env.BRAZE_MCP_URL?.trim();
  if (set) {
    try {
      const u = new URL(set);
      if (u.protocol === "https:" && MCP_HOSTS.has(u.host)) return u.toString().replace(/\/+$/, "");
    } catch {}
    return { error: `BRAZE_MCP_URL must be https://mcp.braze.com/mcp or https://mcp.braze.eu/mcp, got ${set}` };
  }
  const rest = process.env.BRAZE_REST_ENDPOINT ?? process.env.BRAZE_PROD_REST_ENDPOINT ?? "";
  return /\.braze\.eu\/?$/.test(rest.trim()) ? "https://mcp.braze.eu/mcp" : "https://mcp.braze.com/mcp";
}

/** The address Braze sends the browser back to. An admin approves exactly this in Braze. */
const redirectUri = (): string | { error: string } => {
  const set = process.env.BRAZE_OPERATOR_REDIRECT_URL?.trim();
  if (!set) return { error: "Set BRAZE_OPERATOR_REDIRECT_URL to this app's https address followed by /api/braze/operator/callback." };
  try {
    const u = new URL(set);
    if (u.protocol === "https:" || u.hostname === "localhost") return u.toString();
  } catch {}
  return { error: `BRAZE_OPERATOR_REDIRECT_URL must be an https address, got ${set}` };
};

/* ------------------------------------------------------------ storage */

function cipherKey(): Buffer | null {
  const secret = process.env.BRAZE_OPERATOR_SECRET?.trim();
  return secret && secret.length >= 32 ? createHash("sha256").update(secret).digest() : null;
}

async function load(): Promise<Stored | null> {
  const row = await db.query.settings.findFirst({ where: eq(settings.key, KEY) });
  const key = cipherKey();
  const box = row?.value as { iv?: string; tag?: string; data?: string } | undefined;
  if (!key || !box?.iv || !box.tag || !box.data) return null;
  try {
    const d = createDecipheriv("aes-256-gcm", key, Buffer.from(box.iv, "base64"));
    d.setAuthTag(Buffer.from(box.tag, "base64"));
    return JSON.parse(Buffer.concat([d.update(Buffer.from(box.data, "base64")), d.final()]).toString("utf8")) as Stored;
  } catch {
    // A changed secret: the row is unreadable, which is the same as never signed in.
    return null;
  }
}

async function save(stored: Stored, userId: string | null): Promise<void> {
  const key = cipherKey();
  if (!key) throw new Error("BRAZE_OPERATOR_SECRET is not set.");
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([c.update(JSON.stringify(stored), "utf8"), c.final()]);
  const value = { iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), data: data.toString("base64") };
  const existing = await db.query.settings.findFirst({ where: eq(settings.key, KEY) });
  if (existing)
    await db
      .update(settings)
      .set({ value: value as never, versionNo: existing.versionNo + 1, updatedBy: userId ?? existing.updatedBy, updatedAt: new Date() })
      .where(eq(settings.key, KEY));
  else await db.insert(settings).values({ key: KEY, value: value as never, updatedBy: userId });
}

/* ------------------------------------------------------------ discovery */

const json = async (url: string, init?: RequestInit): Promise<Record<string, unknown> | null> => {
  try {
    const res = await fetch(url, { ...init, cache: "no-store", signal: AbortSignal.timeout(15_000) });
    return res.ok ? ((await res.json()) as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

/** Where the server signs people in, from its protected-resource metadata and its authorization server's metadata. */
async function discover(mcp: string): Promise<Server | { error: string }> {
  const u = new URL(mcp);
  const resource =
    (await json(`${u.origin}/.well-known/oauth-protected-resource${u.pathname}`)) ?? (await json(`${u.origin}/.well-known/oauth-protected-resource`));
  const issuer = Array.isArray(resource?.authorization_servers) ? String(resource.authorization_servers[0]) : u.origin;
  const i = new URL(issuer);
  const path = i.pathname === "/" ? "" : i.pathname;
  const meta =
    (await json(`${i.origin}/.well-known/oauth-authorization-server${path}`)) ?? (await json(`${i.origin}/.well-known/openid-configuration${path}`));
  if (typeof meta?.authorization_endpoint !== "string" || typeof meta.token_endpoint !== "string")
    return { error: `Braze's MCP server at ${mcp} did not say where to sign in.` };
  const scopes = Array.isArray(resource?.scopes_supported) ? resource.scopes_supported.filter((s): s is string => typeof s === "string") : [];
  return {
    authorize: meta.authorization_endpoint,
    token: meta.token_endpoint,
    register: typeof meta.registration_endpoint === "string" ? meta.registration_endpoint : null,
    resource: typeof resource?.resource === "string" ? resource.resource : mcp,
    scope: scopes.length ? scopes.join(" ") : null,
  };
}

/** Registers the app with Braze once (Dynamic Client Registration). */
async function register(server: Server, redirect: string): Promise<Stored["client"] | { error: string }> {
  if (!server.register) return { error: "Braze's MCP server offers no client registration this app can use." };
  const reply = await json(server.register, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Content Factory",
      redirect_uris: [redirect],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  if (typeof reply?.client_id !== "string") return { error: "Braze did not register the app as a client." };
  return { id: reply.client_id, secret: typeof reply.client_secret === "string" ? reply.client_secret : null, redirectUri: redirect };
}

const b64url = (b: Buffer) => b.toString("base64url");

/* ------------------------------------------------------------ sign-in */

/** Where to send the admin's browser to sign the app in, as the dedicated Braze user. */
export async function startSignIn(userId: string): Promise<{ url: string } | { error: string }> {
  if (!cipherKey()) return { error: "Set BRAZE_OPERATOR_SECRET (32 characters or more) before signing in, so the tokens are stored encrypted." };
  const mcp = mcpUrl();
  if (typeof mcp !== "string") return mcp;
  const redirect = redirectUri();
  if (typeof redirect !== "string") return redirect;
  const known = await load();
  const server = known?.mcpUrl === mcp ? known.server : await discover(mcp);
  if ("error" in server) return server;
  const client = known?.mcpUrl === mcp && known.client.redirectUri === redirect ? known.client : await register(server, redirect);
  if ("error" in client) return client;

  const verifier = b64url(randomBytes(32));
  const state = b64url(randomBytes(16));
  await save(
    { mcpUrl: mcp, server, client, tokens: known?.tokens ?? null, pending: { state, verifier, at: Date.now() }, signedInAt: known?.signedInAt ?? null, lost: known?.lost ?? null },
    userId,
  );
  const url = new URL(server.authorize);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: client.id,
    redirect_uri: redirect,
    code_challenge: b64url(createHash("sha256").update(verifier).digest()),
    code_challenge_method: "S256",
    state,
    resource: server.resource,
    ...(server.scope ? { scope: server.scope } : {}),
  }).toString();
  return { url: url.toString() };
}

async function tokenCall(stored: Stored, grant: Record<string, string>): Promise<NonNullable<Stored["tokens"]> | { error: string }> {
  let res: Response;
  try {
    res = await fetch(stored.server.token, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        ...grant,
        client_id: stored.client.id,
        ...(stored.client.secret ? { client_secret: stored.client.secret } : {}),
        resource: stored.server.resource,
      }).toString(),
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return { error: "Braze's sign-in could not be reached." };
  }
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || typeof body.access_token !== "string")
    return { error: `Braze refused the sign-in (HTTP ${res.status}${typeof body.error === "string" ? `: ${body.error}` : ""}).` };
  return {
    access: body.access_token,
    refresh: typeof body.refresh_token === "string" ? body.refresh_token : (grant.refresh_token ?? null),
    expiresAt: typeof body.expires_in === "number" ? Date.now() + body.expires_in * 1000 : null,
  };
}

/** Finishes the sign-in Braze sent the browser back from. */
export async function finishSignIn(params: URLSearchParams, userId: string): Promise<{ ok: true } | { error: string }> {
  const stored = await load();
  const pending = stored?.pending;
  if (!stored || !pending || pending.state !== params.get("state") || Date.now() - pending.at > PENDING_MS)
    return { error: "This sign-in was not started here, or took too long. Start it again." };
  const denied = params.get("error");
  if (denied) return { error: `Braze did not sign the app in: ${params.get("error_description") ?? denied}.` };
  const code = params.get("code");
  if (!code) return { error: "Braze sent no sign-in code back." };
  const tokens = await tokenCall(stored, { grant_type: "authorization_code", code, redirect_uri: stored.client.redirectUri, code_verifier: pending.verifier });
  if ("error" in tokens) return tokens;
  await save({ ...stored, tokens, pending: null, signedInAt: Date.now(), lost: null }, userId);
  return { ok: true };
}

/** Where the sign-in stands, for the Braze panel. */
export async function signInStatus(): Promise<{ signedIn: boolean; at: number | null; problem: string | null }> {
  if (!cipherKey()) return { signedIn: false, at: null, problem: "BRAZE_OPERATOR_SECRET is not set." };
  const stored = await load();
  if (!stored?.tokens) return { signedIn: false, at: null, problem: stored?.lost ?? "Nobody has signed the app in to Braze yet." };
  return { signedIn: !stored.lost, at: stored.signedInAt, problem: stored.lost };
}

/**
 * A current access token for the MCP server, refreshed when it is about to
 * end. A refresh Braze refuses is recorded, so the panel says a sign-in is
 * needed rather than failing every build the same way.
 */
export async function accessToken(): Promise<{ token: string; mcpUrl: string } | { error: string }> {
  const stored = await load();
  if (!stored?.tokens || stored.lost) return { error: stored?.lost ?? "Nobody has signed the app in to Braze yet. An admin does that once, from the Braze panel at Output." };
  const { tokens } = stored;
  if (tokens.expiresAt === null || tokens.expiresAt - EARLY_MS > Date.now()) return { token: tokens.access, mcpUrl: stored.mcpUrl };
  return refreshed(stored);
}

/** After Braze refused a token it had not expired: try one refresh before giving up. */
export async function refreshAfterRefusal(): Promise<{ token: string; mcpUrl: string } | { error: string }> {
  const stored = await load();
  if (!stored?.tokens || stored.lost) return { error: stored?.lost ?? "Nobody has signed the app in to Braze yet." };
  return refreshed(stored);
}

async function refreshed(stored: Stored): Promise<{ token: string; mcpUrl: string } | { error: string }> {
  const lose = async (why: string) => {
    await save({ ...stored, lost: why }, null);
    return { error: why };
  };
  if (!stored.tokens?.refresh) return lose("Braze's sign-in has ended and gave no way to renew it. An admin signs the app in again, from the Braze panel at Output.");
  const tokens = await tokenCall(stored, { grant_type: "refresh_token", refresh_token: stored.tokens.refresh });
  if ("error" in tokens) return lose(`Braze would not renew the sign-in: ${tokens.error} An admin signs the app in again, from the Braze panel at Output.`);
  await save({ ...stored, tokens }, null);
  return { token: tokens.access, mcpUrl: stored.mcpUrl };
}
