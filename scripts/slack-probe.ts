#!/usr/bin/env tsx
/**
 * Slack workspace capability probe — the verification step before Slice A.
 *
 * The notifier depends on things a Slack app may or may not have been granted,
 * and the answers change the design rather than just the config:
 *
 *   - Does `chat.postMessage` to a `U…` id work under `chat:write` alone? If it
 *     does, the DM path drops both the `im:write` scope and a `conversations.open`
 *     round-trip per message.
 *   - Was `users:read.email` granted? If it was, the app maps its own users to
 *     Slack accounts by email and nobody transcribes member IDs by hand. If it
 *     was not, an admin panel has to be built instead.
 *   - Is the bot actually in the channel it is meant to post to? `not_in_channel`
 *     is a setup error that otherwise burns five retries and stays invisible.
 *
 * Documentation is not evidence, so this asks the workspace itself — the same
 * reasoning as `scripts/ai-probe.ts` for the Nexos gateway.
 *
 *   SLACK_BOT_TOKEN=xoxb-… npm run slack:probe
 *
 * Optional, and each one enables the checks that need it:
 *   SLACK_PROBE_CHANNEL=C…          a channel to test a real post against
 *   SLACK_PROBE_EMAIL=you@nordsec.com   an address to test lookup + DM against
 *
 * It posts at most three short messages, each labelled as a probe, and writes
 * nothing to the database.
 */
export {}; // top-level await needs this file to be a module

const token = process.env.SLACK_BOT_TOKEN;
const probeChannel = process.env.SLACK_PROBE_CHANNEL;
const probeEmail = process.env.SLACK_PROBE_EMAIL;

if (!token) {
  console.error("SLACK_BOT_TOKEN is not set.");
  process.exit(1);
}
if (!token.startsWith("xoxb-")) {
  console.error(
    `SLACK_BOT_TOKEN starts with "${token.slice(0, 5)}…" — it must start with "xoxb-".\n` +
      "A user token (xoxp-) posts as you, not as the app, and cannot be used here.",
  );
  process.exit(1);
}

type SlackResponse = Record<string, unknown> & { ok: boolean; error?: string };

async function call(method: string, body: unknown): Promise<SlackResponse> {
  const res = await fetch(`https://slack.com/api/${method}`, {
    method: "POST",
    headers: {
      authorization: `[REDACTED]`,
      "content-type": "application/json; charset=utf-8",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  // Slack answers `{ok:false}` with HTTP 200; only 429 and 5xx are transport
  // failures. This is the same shape as a refusal arriving as `stop_reason`.
  if (res.status === 429)
    return { ok: false, error: `ratelimited (retry after ${res.headers.get("retry-after")}s)` };
  if (!res.ok) return { ok: false, error: `http_${res.status}` };
  return (await res.json()) as SlackResponse;
}

const results: Array<{ name: string; ok: boolean; note?: string }> = [];
const record = (name: string, ok: boolean, note?: string) => {
  results.push({ name, ok, note });
  console.log(`${ok ? "  ok  " : " FAIL "} ${name}${note ? ` — ${note}` : ""}`);
};

console.log("\nProbing the Slack workspace.\n");

// 1 — the token itself
const auth = await call("auth.test", {});
if (!auth.ok) {
  record("auth.test", false, String(auth.error));
  console.error(
    "\nThe token is not usable, so nothing below would mean anything. " +
      "invalid_auth means it is wrong or revoked; account_inactive means the app was uninstalled.",
  );
  process.exit(1);
}
const botUserId = String(auth.user_id ?? "");
record(
  "auth.test",
  true,
  `team ${auth.team} · app user ${auth.user} (${botUserId})`,
);

// 2 — which scopes were actually granted. auth.test does not return them, but
// every response carries them in a header on the apps.* endpoints; the reliable
// read is to call something and see whether it says missing_scope.
const scopeProbe = await fetch("https://slack.com/api/auth.test", {
  method: "POST",
  headers: { authorization: `[REDACTED]` },
});
const granted = (scopeProbe.headers.get("x-oauth-scopes") ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
if (granted.length) {
  console.log(`\n       granted scopes: ${granted.join(" ")}\n`);
  for (const needed of ["chat:write", "chat:write.public", "im:write", "users:read", "users:read.email"])
    record(`scope ${needed}`, granted.includes(needed), granted.includes(needed) ? undefined : "not granted");
} else {
  console.log("\n       (the workspace did not return an x-oauth-scopes header; inferring from the calls below)\n");
}

// 3 — email → user id. This decides whether auto-mapping is possible at all.
let lookedUpUserId: string | null = null;
if (probeEmail) {
  const res = await call("users.lookupByEmail", { email: probeEmail });
  if (res.ok) {
    lookedUpUserId = String((res.user as { id?: string })?.id ?? "");
    record("users.lookupByEmail", true, `${probeEmail} → ${lookedUpUserId}`);
  } else {
    record("users.lookupByEmail", false, String(res.error));
    if (res.error === "missing_scope")
      console.log("         → users:read.email was not granted. Build the manual admin field instead.");
    if (res.error === "users_not_found")
      console.log("         → the scope works, but no Slack account has that address.");
  }
} else {
  console.log("  skip  users.lookupByEmail — set SLACK_PROBE_EMAIL to test it\n");
}

// 4 — THE question: can we DM by user id without conversations.open?
const dmTarget = lookedUpUserId || process.env.SLACK_PROBE_USER || null;
if (dmTarget) {
  const direct = await call("chat.postMessage", {
    channel: dmTarget,
    text: "Content Factory probe — DM sent straight to a user id, no conversations.open.",
  });
  record(
    "chat.postMessage → U… directly",
    direct.ok,
    direct.ok ? "works: im:write and the extra round-trip are unnecessary" : String(direct.error),
  );

  if (!direct.ok) {
    const opened = await call("conversations.open", { users: dmTarget });
    if (opened.ok) {
      const imId = String((opened.channel as { id?: string })?.id ?? "");
      const viaOpen = await call("chat.postMessage", {
        channel: imId,
        text: "Content Factory probe — DM via conversations.open.",
      });
      record("conversations.open → post", viaOpen.ok, viaOpen.ok ? `im ${imId}` : String(viaOpen.error));
    } else {
      record("conversations.open", false, String(opened.error));
    }
  }
} else {
  console.log("  skip  DM path — set SLACK_PROBE_EMAIL or SLACK_PROBE_USER to test it\n");
}

// 5 — the channel post, and whether the bot was invited
if (probeChannel) {
  const posted = await call("chat.postMessage", {
    channel: probeChannel,
    text: "Content Factory probe — channel post.",
  });
  record("chat.postMessage → channel", posted.ok, posted.ok ? `ts ${posted.ts}` : String(posted.error));
  if (posted.error === "not_in_channel")
    console.log(`         → invite the app: /invite @${auth.user} in that channel, or grant chat:write.public.`);
  if (posted.error === "channel_not_found")
    console.log("         → wrong id, or a private channel the app cannot see.");
} else {
  console.log("  skip  channel post — set SLACK_PROBE_CHANNEL to test it\n");
}

// Verdict
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);

const dmDirect = results.find((r) => r.name === "chat.postMessage → U… directly")?.ok;
const emailOk = results.find((r) => r.name === "users.lookupByEmail")?.ok;

console.log("\nWhat this means for the build:");
console.log(
  dmDirect === undefined
    ? "  · DM path      unknown — re-run with SLACK_PROBE_EMAIL set."
    : dmDirect
      ? "  · DM path      post straight to the user id. Drop im:write and conversations.open."
      : "  · DM path      conversations.open first. Keep im:write.",
);
console.log(
  emailOk === undefined
    ? "  · User mapping unknown — re-run with SLACK_PROBE_EMAIL set."
    : emailOk
      ? "  · User mapping auto-resolve by email. No admin panel needed for Slice A."
      : "  · User mapping NOT available — build the manual admin field (Slice D).",
);

process.exit(failed.length > 0 ? 1 : 0);
