/**
 * The inbox test's own way to Braze, and the only code here that can send an
 * email. It has its own key and its own two paths, and borrows neither from
 * the upload: without every BRAZE_TEST_SEND setting it makes no call at all.
 * A message goes to one named Braze user. There is no segment, campaign or
 * broadcast, and nothing is ever tried twice.
 */
import type { BrazeTestUser } from "@/lib/braze-test-users";
import { envFlag, EnvError } from "@/server/env";
import { BRAZE_ENDPOINT, BRAZE_TARGETS, brazeConfig, type BrazeConfig } from "./client";

export type TestSendConfig = {
  key: string;
  endpoint: string;
  workspace: string;
  appId: string;
  from: string;
  replyTo: string;
};

const ENV = {
  key: "BRAZE_TEST_SEND_API_KEY",
  endpoint: "BRAZE_TEST_SEND_REST_ENDPOINT",
  workspace: "BRAZE_TEST_SEND_WORKSPACE_NAME",
  appId: "BRAZE_TEST_SEND_APP_ID",
  from: "BRAZE_TEST_SEND_FROM",
  replyTo: "BRAZE_TEST_SEND_REPLY_TO",
} as const satisfies Record<keyof TestSendConfig, string>;

const TIMEOUT_MS = 15_000;
/** Braze's limit on external IDs in one lookup. */
const LOOKUP_MAX = 50;

/** Ready settings, or the sentence that says why no test can be sent. */
export function testSendConfig(): TestSendConfig | { error: string } {
  try {
    if (!envFlag("BRAZE_TEST_SEND", false))
      return { error: "The inbox test is switched off. An admin can turn it on with BRAZE_TEST_SEND." };
  } catch (e) {
    if (e instanceof EnvError) return { error: e.message };
    throw e;
  }
  const read = (name: string) => process.env[name]?.trim() ?? "";
  const config: TestSendConfig = {
    key: read(ENV.key),
    endpoint: read(ENV.endpoint).replace(/\/+$/, ""),
    workspace: read(ENV.workspace),
    appId: read(ENV.appId),
    from: read(ENV.from),
    replyTo: read(ENV.replyTo),
  };
  const missing = (Object.keys(ENV) as Array<keyof TestSendConfig>).filter((k) => !config[k]).map((k) => ENV[k]);
  if (missing.length) return { error: `The inbox test is not set up yet. Missing: ${missing.join(", ")}.` };
  if (!BRAZE_ENDPOINT.test(config.endpoint))
    return { error: `${ENV.endpoint} must look like https://rest.<instance>.braze.com or .eu.` };
  return config;
}

/**
 * The upload connection of the workspace the test sends from. The sending key
 * can't read content blocks or host images, so this one does. UAT and
 * production can share a REST address, so the name has to match as well.
 */
export function uploadConnectionFor(c: TestSendConfig): BrazeConfig | { error: string } {
  const matches = BRAZE_TARGETS.flatMap((target) => {
    const upload = brazeConfig(target);
    return upload && !("error" in upload) && upload.endpoint === c.endpoint && sameText(upload.workspace, c.workspace) ? [upload] : [];
  });
  if (matches.length === 1) return matches[0];
  return {
    error: matches.length
      ? `Two upload workspaces are called ${c.workspace}, so the inbox test can't tell which one it sends from. Give BRAZE_WORKSPACE_NAME and BRAZE_PROD_WORKSPACE_NAME different names.`
      : `The inbox test sends from ${c.workspace}, and no upload workspace has that name and REST address. Set ${ENV.workspace} and ${ENV.endpoint} to those of the workspace the emails are uploaded to.`,
  };
}

const sameText = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** `status` 0 when there was no answer. `body` is null when it could not be read. */
type Reply = { status: number; body: Record<string, unknown> | null; problem: string };

async function post(c: TestSendConfig, path: "/messages/send" | "/users/export/ids", body: Record<string, unknown>): Promise<Reply> {
  // Whatever Braze says ends up in the database and on the page.
  const said = (text: string) => text.split(c.key).join("[key]").slice(0, 300);
  let status = 0;
  try {
    const res = await fetch(c.endpoint + path, {
      method: "POST",
      headers: { authorization: `[REDACTED]`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
      // A redirect followed is a second request.
      redirect: "manual",
    });
    status = res.status;
    const text = await res.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { status, body: null, problem: said(`Braze answered HTTP ${status}: ${text || "nothing"}`) };
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return { status, body: null, problem: `Braze answered HTTP ${status} with something unreadable` };
    const answer = parsed as Record<string, unknown>;
    const details = [answer.message, ...errorsIn(answer)].filter(Boolean).map((d) => (typeof d === "string" ? d : JSON.stringify(d)));
    return { status, body: answer, problem: said(`Braze answered HTTP ${status}${details.length ? `: ${details.join("; ")}` : ""}`) };
  } catch (e) {
    const timedOut = e instanceof Error && e.name === "TimeoutError";
    return { status, body: null, problem: timedOut ? "Braze took too long to answer" : "The connection to Braze broke" };
  }
}

const errorsIn = (body: Record<string, unknown>): unknown[] =>
  Array.isArray(body.errors) ? body.errors : body.errors ? [body.errors] : [];

const ok = (status: number) => status >= 200 && status < 300;

/**
 * Why this test must not be sent, or null: every picked inbox has to be a user
 * in the workspace with the email the app knows. A mismatch is reported
 * without the address Braze holds, which may be a customer's.
 */
export async function recipientsRefusal(c: TestSendConfig, users: BrazeTestUser[]): Promise<string | null> {
  const found = new Map<string, unknown>();
  for (let i = 0; i < users.length; i += LOOKUP_MAX) {
    const reply = await post(c, "/users/export/ids", {
      external_ids: users.slice(i, i + LOOKUP_MAX).map((u) => u.externalId),
      fields_to_export: ["external_id", "email"],
    });
    if (!ok(reply.status) || !Array.isArray(reply.body?.users))
      return `Couldn't check the test inboxes in ${c.workspace}: ${reply.problem}.`;
    for (const u of reply.body.users as Array<{ external_id?: unknown; email?: unknown } | null>)
      if (typeof u?.external_id === "string") found.set(u.external_id, u.email);
  }
  const problems = users.flatMap((u) => {
    if (!found.has(u.externalId)) return [`${u.label} is not a user in ${c.workspace}`];
    const email = found.get(u.externalId);
    if (typeof email !== "string" || !email.trim()) return [`${u.label} has no email in ${c.workspace}`];
    return sameText(email, u.email) ? [] : [`${u.label} has a different email in ${c.workspace} than in the settings`];
  });
  return problems.length ? `${problems.join("; ")}. Fix the test inboxes under Admin, Braze.` : null;
}

export type SendOutcome =
  | { state: "accepted"; dispatchId: string | null }
  | { state: "failed"; reason: string }
  | { state: "unknown"; reason: string };

/**
 * Sends one email to one person, once. Only an answer that rules the email
 * out counts as failed; anything unclear is unknown, since it may have gone.
 */
export async function sendTestEmail(
  c: TestSendConfig,
  externalId: string,
  email: { subject: string; html: string; plainText: string },
): Promise<SendOutcome> {
  const reply = await post(c, "/messages/send", {
    external_user_ids: [externalId],
    messages: {
      email: {
        app_id: c.appId,
        from: c.from,
        reply_to: c.replyTo,
        subject: email.subject,
        body: email.html,
        plaintext_body: email.plainText,
      },
    },
  });
  if (reply.status >= 400 && reply.status < 500) return { state: "failed", reason: `${reply.problem}.` };
  if (ok(reply.status) && reply.body?.message === "success" && errorsIn(reply.body).length === 0)
    return { state: "accepted", dispatchId: typeof reply.body.dispatch_id === "string" ? reply.body.dispatch_id : null };
  return { state: "unknown", reason: `${reply.problem}. It may have been sent.` };
}
