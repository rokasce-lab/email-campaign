/**
 * How the app uploads to Braze and reads from it. Up to two workspaces are configured:
 * the one the team tests in (BRAZE_API_KEY, BRAZE_REST_ENDPOINT) and
 * production (BRAZE_PROD_API_KEY, BRAZE_PROD_REST_ENDPOINT). Nothing moves
 * from one to the other inside Braze: the app holds the approved content and
 * uploads it to each.
 *
 * Every call goes through `brazeCall`, which allows only the paths below.
 * None of them sends, schedules or triggers a message, or touches users; the
 * inbox test does, from `test-send.ts`, with its own key and its own list. The
 * one that makes something able to send later is `/canvas/duplicate`, whose
 * copy must be a draft: `canvas.ts` checks that and it is off unless
 * BRAZE_CANVAS_DUPLICATE is on.
 */

import { createHash } from "node:crypto";

/**
 * `workspace` is the name shown to people. `workspaceId` tells workspaces
 * apart: UAT and production can share one REST host and differ only in the
 * key, so it is the host plus a one-way fingerprint of the key.
 */
export type BrazeConfig = { key: string; endpoint: string; workspace: string; workspaceId: string };

export const BRAZE_TARGETS = ["uat", "production"] as const;
export type BrazeTarget = (typeof BRAZE_TARGETS)[number];

const ENV: Record<BrazeTarget, { key: string; endpoint: string; name: string; fallback: string }> = {
  uat: { key: "BRAZE_API_KEY", endpoint: "BRAZE_REST_ENDPOINT", name: "BRAZE_WORKSPACE_NAME", fallback: "" },
  production: {
    key: "BRAZE_PROD_API_KEY",
    endpoint: "BRAZE_PROD_REST_ENDPOINT",
    name: "BRAZE_PROD_WORKSPACE_NAME",
    fallback: "Braze production",
  },
};

const ALLOWED = new Set([
  "GET /content_blocks/list",
  "GET /content_blocks/info",
  "POST /content_blocks/create",
  "POST /content_blocks/update",
  "GET /canvas/list",
  "GET /canvas/details",
  "GET /canvas/data_summary",
  "POST /canvas/duplicate",
  "GET /templates/email/info",
  "POST /templates/email/create",
  "POST /templates/email/update",
  "POST /media_library/create",
]);

/** A Braze REST address, and nothing else: a key is only ever sent to Braze. */
export const BRAZE_ENDPOINT = /^https:\/\/rest\.[a-z0-9-]+\.braze\.(com|eu)$/;

/** null when Braze isn't configured; an error when it is, wrongly. */
export function brazeConfig(target: BrazeTarget = "uat"): BrazeConfig | { error: string } | null {
  const env = ENV[target];
  const key = process.env[env.key]?.trim();
  const endpoint = process.env[env.endpoint]?.trim().replace(/\/+$/, "");
  if (!key || !endpoint) return null;
  if (!BRAZE_ENDPOINT.test(endpoint)) {
    return { error: `${env.endpoint} must look like https://rest.<instance>.braze.com or .eu, got ${endpoint}` };
  }
  const host = new URL(endpoint).host;
  const workspace = process.env[env.name]?.trim() || env.fallback || host;
  const workspaceId = `${host}#${createHash("sha256").update(key).digest("hex").slice(0, 12)}`;
  return { key, endpoint, workspace, workspaceId };
}

/** The workspaces that are set up, in the order work reaches them. */
export function brazeWorkspaces(): Array<{ target: BrazeTarget; name: string } | { target: BrazeTarget; error: string }> {
  return BRAZE_TARGETS.flatMap((target) => {
    const c = brazeConfig(target);
    if (!c) return [];
    return ["error" in c ? { target, error: c.error } : { target, name: c.workspace }];
  });
}

/** The configured workspace, or the sentence that says why there is none. */
export function requireBraze(target: BrazeTarget): BrazeConfig | { error: string } {
  const c = brazeConfig(target);
  if (c) return c;
  const env = ENV[target];
  return { error: `Braze isn't connected. Set ${env.key} and ${env.endpoint}.` };
}

export type BrazeReply = { status: number; body: Record<string, unknown> };

export async function brazeCall(
  c: BrazeConfig,
  method: "GET" | "POST",
  path: string,
  opts: {
    query?: Record<string, string | number>;
    body?: Record<string, unknown>;
    /** A file upload. Braze's media library refuses base64 in JSON and takes multipart. */
    form?: FormData;
  } = {},
): Promise<BrazeReply> {
  if (!ALLOWED.has(`${method} ${path}`)) throw new Error(`Refusing Braze ${method} ${path}: not allowed.`);
  const url = new URL(c.endpoint + path);
  for (const [k, v] of Object.entries(opts.query ?? {})) url.searchParams.set(k, String(v));
  let res: Response;
  try {
    res = await fetch(url.toString(), {
      method,
      headers: { authorization: `[REDACTED]`, ...(opts.body ? { "content-type": "application/json" } : {}) },
      body: opts.form ?? (opts.body ? JSON.stringify(opts.body) : undefined),
      signal: AbortSignal.timeout(opts.form ? 60_000 : 15_000),
      // Next.js would otherwise keep GET answers, and a read-back must be what Braze holds now.
      cache: "no-store",
    });
  } catch (e) {
    // No answer at all (no network, wrong host, timeout) is an outcome to report, not a crash.
    const timedOut = e instanceof Error && e.name === "TimeoutError";
    return { status: 0, body: { message: timedOut ? "it took too long to answer" : `check the network and ${new URL(c.endpoint).host}` } };
  }
  let text: string;
  try {
    text = await res.text();
  } catch {
    // The answer broke off (Braze's edge closed the socket): as good as none.
    return { status: 0, body: { message: "the connection closed before Braze finished answering" } };
  }
  try {
    return { status: res.status, body: JSON.parse(text) as Record<string, unknown> };
  } catch {
    return { status: res.status, body: { message: text.slice(0, 200) } };
  }
}

/** Braze's own words for a refusal, with the status. */
export const brazeError = (r: BrazeReply): string => {
  const said = typeof r.body.message === "string" && r.body.message ? `: ${r.body.message}` : "";
  return r.status === 0 ? `Braze couldn't be reached${said}` : `Braze answered HTTP ${r.status}${said}`;
};
