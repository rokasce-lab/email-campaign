#!/usr/bin/env tsx
/**
 * Braze probe: proves, against a real workspace, each thing the Braze push
 * relies on, before the push is built.
 *
 * It never sends, schedules or triggers anything, and never touches users.
 * Every request goes through `call()`, which only allows the paths in ALLOWED.
 *
 *   npx tsx --env-file=scripts/.env.local scripts/braze-probe.ts [flags]
 *
 * Env: BRAZE_API_KEY, BRAZE_REST_ENDPOINT (https://rest.<instance>.braze.eu)
 * Optional env, each enabling the checks that need it:
 *   BRAZE_PROBE_HTML          email HTML to push (default: the real cancellation export)
 *   BRAZE_PROBE_CAMPAIGN_ID   a base campaign to read and, with a flag, copy
 *   BRAZE_PROBE_CANVAS_ID     a base Canvas to read and, with a flag, copy
 *   BRAZE_PROBE_TEMPLATE_ID   a CF-PROBE template to update
 *   BRAZE_PROBE_SUBJECT       the subject a created template gets (default: a probe label)
 *   BRAZE_PROBE_PREHEADER     the preheader a created template gets
 *
 * Without flags it only reads. --scan (read-only) ranks the workspace's Canvases
 * and campaigns as candidate bases. Each other flag adds one kind of write:
 *   --create-template      create one template, read it back, read its translations
 *   --update-template      update BRAZE_PROBE_TEMPLATE_ID (only if named CF-PROBE…)
 *   --read-translations    read-only: the strings Braze found in BRAZE_PROBE_TEMPLATE_ID
 *   --upload-image         upload one image (BRAZE_PROBE_IMAGE, default: the demo hero) to the
 *                          media library, trying base64-in-JSON, then multipart; stops at the first that works
 *   --create-block         create one content block that defines a Liquid variable, read it back
 *   --duplicate-campaign   copy BRAZE_PROBE_CAMPAIGN_ID, confirm the copy is a draft
 *   --duplicate-canvas     copy BRAZE_PROBE_CANVAS_ID, confirm the copy is a draft
 *
 * Everything created is named "CF-PROBE <run id> …" and listed in
 * data/braze-probe/<run id>.json. Braze has no delete API for templates,
 * content blocks, campaigns or Canvases, so archive them in the dashboard afterwards.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const env = process.env;
const key = env.BRAZE_API_KEY;
const base = env.BRAZE_REST_ENDPOINT?.replace(/\/+$/, "");
const htmlPath = env.BRAZE_PROBE_HTML ?? "src/server/templates/source/V-Cancelation-Deal-2y67-Main-LOC.html";
const flags = new Set(process.argv.slice(2));
const PREFIX = "CF-PROBE";

if (!key || !base) {
  console.error("Set BRAZE_API_KEY and BRAZE_REST_ENDPOINT.");
  process.exit(1);
}
if (!/^https:\/\/rest\.[a-z0-9-]+\.braze\.(com|eu)$/.test(base)) {
  console.error(`BRAZE_REST_ENDPOINT must look like https://rest.<instance>.braze.com or .eu, got ${base}`);
  process.exit(1);
}

const ALLOWED = new Map<string, "GET" | "POST">([
  ["/templates/email/list", "GET"],
  ["/templates/email/info", "GET"],
  ["/templates/email/create", "POST"],
  ["/templates/email/update", "POST"],
  ["/templates/email/translations/source", "GET"],
  ["/content_blocks/list", "GET"],
  ["/content_blocks/info", "GET"],
  ["/content_blocks/create", "POST"],
  ["/campaigns/list", "GET"],
  ["/campaigns/details", "GET"],
  ["/campaigns/duplicate", "POST"],
  ["/canvas/list", "GET"],
  ["/canvas/details", "GET"],
  ["/canvas/duplicate", "POST"],
  ["/media_library/create", "POST"],
]);

type Json = Record<string, unknown>;
type Reply = { status: number; body: Json };

async function call(path: string, params: Record<string, string | number> = {}, body?: Json): Promise<Reply> {
  const method = ALLOWED.get(path);
  if (!method) throw new Error(`Refusing ${path}: not in the probe's allowlist.`);
  if ((method === "POST") !== (body !== undefined)) throw new Error(`${path} is ${method}-only.`);
  const url = new URL(base + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  const res = await fetch(url, {
    method,
    headers: { authorization: `[REDACTED]`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  try {
    return { status: res.status, body: JSON.parse(text) as Json };
  } catch {
    return { status: res.status, body: { raw: text.slice(0, 300) } };
  }
}

type Outcome = "PASS" | "FAIL" | "SKIP";
const results: Array<{ check: string; outcome: Outcome; detail: string }> = [];
const created: Array<{ kind: string; id: string; name: string }> = [];
const runId = new Date().toISOString().replace(/[:.]/g, "-");
const report = (check: string, outcome: Outcome, detail: string) => {
  results.push({ check, outcome, detail });
  console.log(`${outcome}  ${check}: ${detail}`);
};
const ok = (r: Reply) => r.status >= 200 && r.status < 300;
const why = (r: Reply) => `HTTP ${r.status} ${String(r.body.message ?? r.body.errors ?? r.body.raw ?? "")}`.trim();
const html = readFileSync(htmlPath, "utf8");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * What a campaign or Canvas carries, in a form two copies can be compared by:
 * channel per message, and for email the subject and a body fingerprint.
 */
function messageShape(messages: unknown): string[] {
  const list = Array.isArray(messages) ? messages : Object.values((messages as Json) ?? {});
  return list.map((m) => {
    const msg = m as Json;
    const channel = String(msg.channel ?? msg.type ?? "?");
    if (!/email/i.test(channel)) return channel;
    const b = typeof msg.body === "string" ? `${msg.body.length}B body` : "no body in API";
    return `${channel}(${msg.subject ? `"${String(msg.subject).slice(0, 40)}"` : "no subject"}, ${b})`;
  });
}
function canvasShape(d: Json): string[] {
  const steps = (d.steps as Json[]) ?? [];
  return steps.map((s) => `${s.name} [${((s.channels as string[]) ?? []).join(",")}]${s.messages ? ` ${messageShape(s.messages).join(" ")}` : ""}`);
}

// ── Reads ──────────────────────────────────────────────────────────────────

const templates = await call("/templates/email/list", { limit: 5 });
report("read templates", ok(templates) ? "PASS" : "FAIL", ok(templates) ? "templates.email.list works" : why(templates));

// Braze refuses a template whose content blocks do not exist, so the push checks first.
const blocks = await call("/content_blocks/list", { limit: 1000 });
if (ok(blocks)) {
  const list = (blocks.body.content_blocks as Array<{ name: string; content_block_id: string }>) ?? [];
  const referenced = [...new Set([...html.matchAll(/content_blocks\.\$\{([^}]+)\}/g)].map((m) => m[1]))];
  const missing = referenced.filter((n) => !list.some((b) => b.name === n));
  report("content-block preflight", missing.length ? "FAIL" : "PASS", `${referenced.length - missing.length} of ${referenced.length} referenced blocks exist${missing.length ? `; missing: ${missing.join(", ")}` : ""}`);
  const loc = list.find((b) => referenced.includes(b.name) && b.name.endsWith("_LOC"));
  if (loc) {
    const info = await call("/content_blocks/info", { content_block_id: loc.content_block_id });
    const tags = String(info.body.content ?? "").match(/\{%\s*translation\b/g)?.length ?? 0;
    report("read a _LOC content block", ok(info) ? "PASS" : "FAIL", ok(info) ? `${loc.name}: ${tags} translation tags, used in ${info.body.inclusion_count ?? "?"} messages` : why(info));
  }
} else report("content-block preflight", "FAIL", why(blocks));

const campaignId = env.BRAZE_PROBE_CAMPAIGN_ID;
let baseCampaign: Json | null = null;
if (campaignId) {
  const d = await call("/campaigns/details", { campaign_id: campaignId });
  if (ok(d)) baseCampaign = d.body;
  report("read base campaign", ok(d) ? "PASS" : "FAIL", ok(d) ? `"${d.body.name}", draft=${d.body.draft}, messages: ${messageShape(d.body.messages).join("; ")}` : why(d));
} else report("read base campaign", "SKIP", "set BRAZE_PROBE_CAMPAIGN_ID");

const canvasId = env.BRAZE_PROBE_CANVAS_ID;
let baseCanvas: Json | null = null;
if (canvasId) {
  const d = await call("/canvas/details", { canvas_id: canvasId });
  if (ok(d)) baseCanvas = d.body;
  report("read base Canvas", ok(d) ? "PASS" : "FAIL", ok(d) ? `"${d.body.name}", draft=${d.body.draft}, steps: ${canvasShape(d.body).join("; ")}` : why(d));
} else report("read base Canvas", "SKIP", "set BRAZE_PROBE_CANVAS_ID");

// ── Scan: which existing Canvas or campaign makes the best base ────────────

if (flags.has("--scan")) {
  const retention = /cancel|renew|retention|x-?sell|winback|win-back|expir|reminder|dip|v-campaign/i;
  type Row = { kind: string; id: string; name: string; draft: unknown; emails: number; shape: string; score: number };
  const rows: Row[] = [];
  const score = (name: string, emails: number) => (retention.test(name) ? 2 : 0) + Math.min(emails, 3);

  for (let page = 0; page < 10; page++) {
    const l = await call("/canvas/list", { page, include_archived: "false" });
    if (!ok(l)) { report("scan Canvases", "FAIL", why(l)); break; }
    const items = (l.body.canvases as Json[]) ?? [];
    for (const c of items) {
      const d = await call("/canvas/details", { canvas_id: String(c.id) });
      if (!ok(d)) continue;
      const steps = (d.body.steps as Json[]) ?? [];
      const emails = steps.filter((st) => ((st.channels as string[]) ?? []).some((ch) => /email/i.test(ch))).length;
      rows.push({ kind: "Canvas", id: String(c.id), name: String(c.name), draft: d.body.draft, emails, shape: `${steps.length} steps`, score: score(String(c.name), emails) });
    }
    if (items.length < 100) break;
  }

  for (let page = 0; page < 10; page++) {
    const l = await call("/campaigns/list", { page, include_archived: "false" });
    if (!ok(l)) { report("scan campaigns", "FAIL", why(l)); break; }
    const items = (l.body.campaigns as Json[]) ?? [];
    for (const c of items) {
      const d = await call("/campaigns/details", { campaign_id: String(c.id) });
      if (!ok(d)) continue;
      const shape = messageShape(d.body.messages);
      const emails = shape.filter((m) => /email/i.test(m)).length;
      rows.push({ kind: "campaign", id: String(c.id), name: String(c.name), draft: d.body.draft, emails, shape: shape.join(", "), score: score(String(c.name), emails) });
    }
    if (items.length < 100) break;
  }

  rows.sort((a, b) => b.score - a.score || b.emails - a.emails);
  console.log(`\nScanned ${rows.length} (best bases first):`);
  for (const r of rows.slice(0, 15)) console.log(`  [${r.score}] ${r.kind.padEnd(8)} ${r.id}  emails=${r.emails} draft=${r.draft}  ${r.name}  (${r.shape})`);
  report("scan", rows.length ? "PASS" : "FAIL", `${rows.filter((r) => r.kind === "Canvas").length} Canvases, ${rows.filter((r) => r.kind === "campaign").length} campaigns read`);
  mkdirSync("data/braze-probe", { recursive: true });
  writeFileSync(`data/braze-probe/${runId}-scan.json`, JSON.stringify(rows, null, 2));
}

// ── Writes, each behind its own flag ───────────────────────────────────────

if (flags.has("--create-template")) {
  const name = `${PREFIX} ${runId} template`;
  const c = await call("/templates/email/create", {}, { template_name: name, subject: env.BRAZE_PROBE_SUBJECT || "CF probe, do not use", preheader: env.BRAZE_PROBE_PREHEADER ?? "", body: html });
  const id = c.body.email_template_id as string | undefined;
  if (ok(c) && id) {
    created.push({ kind: "email template", id, name });
    const back = await call("/templates/email/info", { email_template_id: id });
    report("create template, round trip", back.body.body === html ? "PASS" : "FAIL", back.body.body === html ? `body identical (${id})` : `body differs (${html.length} → ${String(back.body.body ?? "").length} chars)`);
    const src = await call("/templates/email/translations/source", { template_id: id });
    const n = Object.keys((src.body.translations as { translation_map?: Json })?.translation_map ?? {}).length;
    report("read template translations", ok(src) ? "PASS" : "FAIL", ok(src) ? `${n} strings found` : why(src));
  } else report("create template, round trip", "FAIL", why(c));
}

if (flags.has("--read-translations")) {
  const id = env.BRAZE_PROBE_TEMPLATE_ID;
  if (!id) report("read template translations", "SKIP", "set BRAZE_PROBE_TEMPLATE_ID");
  else {
    const src = await call("/templates/email/translations/source", { template_id: id });
    const map = (src.body.translations as { translation_map?: Json })?.translation_map ?? {};
    report(
      "read template translations",
      ok(src) ? "PASS" : "FAIL",
      ok(src) ? `${Object.keys(map).length} strings: ${Object.entries(map).map(([k, v]) => `${k} = "${String(v).slice(0, 40)}"`).join("; ")}` : why(src),
    );
  }
}

if (flags.has("--upload-image")) {
  const file = env.BRAZE_PROBE_IMAGE ?? "src/server/db/demo/hero-braze-call-protection-26Q1-1200x675.png";
  const bytes = readFileSync(file);
  const name = `${PREFIX} ${runId} image`;
  const attempts: Array<[string, () => Promise<Reply>]> = [
    ["base64 in JSON", () => call("/media_library/create", {}, { name, asset_file: bytes.toString("base64") })],
    [
      "multipart",
      async () => {
        if (!ALLOWED.has("/media_library/create")) throw new Error("not allowed");
        const form = new FormData();
        form.append("name", name);
        form.append("asset_file", new Blob([bytes], { type: "image/png" }), file.split("/").pop());
        const res = await fetch(`${base}/media_library/create`, {
          method: "POST",
          headers: { authorization: `[REDACTED]` },
          body: form,
          signal: AbortSignal.timeout(30_000),
        });
        const text = await res.text();
        try {
          return { status: res.status, body: JSON.parse(text) as Json };
        } catch {
          return { status: res.status, body: { raw: text.slice(0, 300) } };
        }
      },
    ],
  ];
  for (const [how, attempt] of attempts) {
    const r = await attempt();
    const asset = ((r.body.new_assets as Json[]) ?? [])[0];
    if (ok(r) && asset?.url) {
      created.push({ kind: "media library image", id: String(asset.url), name });
      report(`upload image (${how})`, "PASS", `${asset.url} (${asset.size} bytes)`);
      break;
    }
    report(`upload image (${how})`, "FAIL", `${why(r)} ${JSON.stringify(r.body.errors ?? "")}`.trim());
  }
}

if (flags.has("--update-template")) {
  const id = env.BRAZE_PROBE_TEMPLATE_ID;
  const current = id ? await call("/templates/email/info", { email_template_id: id }) : null;
  const name = String(current?.body.template_name ?? "");
  if (!id) report("update template", "SKIP", "set BRAZE_PROBE_TEMPLATE_ID");
  else if (!current || !ok(current)) report("update template", "FAIL", current ? why(current) : "no reply");
  else if (!name.startsWith(PREFIX)) report("update template", "FAIL", `refused: "${name}" is not a ${PREFIX} template`);
  else {
    // A revision is a re-push of the whole body to the same template ID.
    const revised = `${html}\n<!-- ${PREFIX} revision ${runId} -->`;
    const u = await call("/templates/email/update", {}, { email_template_id: id, subject: `CF probe revision ${runId}`, body: revised });
    const back = ok(u) ? await call("/templates/email/info", { email_template_id: id }) : u;
    report("update template, round trip", back.body.body === revised ? "PASS" : "FAIL", back.body.body === revised ? `"${name}" now holds the revision` : why(back));
  }
}

if (flags.has("--create-block")) {
  // The shape the app uploads app copy in: captures on one line, nothing printed.
  const name = `${PREFIX}_${runId.replace(/[^A-Za-z0-9]/g, "")}_app_copy`;
  const content = `{% comment %}${PREFIX}{% endcomment %}{% capture cf_probe_title %}Probe "title" {{\${first_name}}}{% endcapture %}`;
  const c = await call("/content_blocks/create", {}, { name, description: `${PREFIX}: Content Factory probe.`, content, state: "active" });
  const id = c.body.content_block_id as string | undefined;
  if (ok(c) && id) {
    created.push({ kind: "content block", id, name });
    const back = await call("/content_blocks/info", { content_block_id: id });
    report("create content block, round trip", back.body.content === content ? "PASS" : "FAIL", back.body.content === content ? `content identical (${name}). Now include it in a draft message and preview {{cf_probe_title}}.` : `content differs: ${String(back.body.content ?? "").slice(0, 120)}`);
  } else report("create content block, round trip", "FAIL", why(c));
}

async function duplicate(kind: "campaign" | "Canvas", path: "/campaigns/duplicate" | "/canvas/duplicate", baseId: string | undefined, baseDetails: Json | null) {
  const check = `duplicate ${kind}`;
  if (!baseId) return report(check, "SKIP", `set BRAZE_PROBE_${kind.toUpperCase()}_ID`);
  if (!baseDetails) return report(check, "SKIP", `base ${kind} could not be read`);
  const name = `${PREFIX} ${runId} ${kind} copy`;
  const idField = kind === "campaign" ? "campaign_id" : "canvas_id";
  const d = await call(path, {}, { [idField]: baseId, name, description: `${PREFIX}: Content Factory probe. Do not launch.` });
  if (!ok(d)) return report(check, "FAIL", why(d));
  let newId = (d.body[idField] ?? d.body.id) as string | undefined;
  // Canvas copies may be created in the background: find the copy by name.
  for (let i = 0; !newId && kind === "Canvas" && i < 6; i++) {
    await sleep(2_000);
    const l = await call("/canvas/list", { page: 0, sort_direction: "desc" });
    newId = ((l.body.canvases as Json[]) ?? []).find((c) => c.name === name)?.id as string | undefined;
  }
  created.push({ kind, id: newId ?? "pending, check the dashboard", name });
  if (!newId) return report(check, "FAIL", `accepted (HTTP ${d.status}) but the copy was not found yet`);
  const details = await call(kind === "campaign" ? "/campaigns/details" : "/canvas/details", { [idField]: newId });
  if (!ok(details)) return report(check, "FAIL", `copy ${newId} unreadable: ${why(details)}`);
  // A copy that is not a draft could go live: that fails the check loudly.
  const draft = details.body.draft === true;
  const shape = kind === "campaign" ? messageShape(details.body.messages) : canvasShape(details.body);
  const baseShape = kind === "campaign" ? messageShape(baseDetails.messages) : canvasShape(baseDetails);
  const same = JSON.stringify(shape) === JSON.stringify(baseShape);
  report(check, draft ? "PASS" : "FAIL", `${newId}, draft=${details.body.draft}${draft ? "" : " (NOT A DRAFT: check it in the dashboard now)"}; structure ${same ? "matches the base" : `differs: ${shape.join("; ")}`}`);
}

if (flags.has("--duplicate-campaign")) await duplicate("campaign", "/campaigns/duplicate", campaignId, baseCampaign);
if (flags.has("--duplicate-canvas")) await duplicate("Canvas", "/canvas/duplicate", canvasId, baseCanvas);

mkdirSync("data/braze-probe", { recursive: true });
const out = `data/braze-probe/${runId}.json`;
writeFileSync(out, JSON.stringify({ runId, base, flags: [...flags], results, created }, null, 2));
console.log(`\nCreated ${created.length} object(s)${created.map((o) => `\n  ${o.kind}: ${o.name} (${o.id})`).join("")}`);
console.log(`Report: ${out}`);
