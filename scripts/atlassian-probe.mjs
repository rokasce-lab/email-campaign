#!/usr/bin/env node
// Tests the Atlassian key in .env.local against the knowledge base page and, with --jira,
// the RT project. Read-only: it never writes, and it never prints the key.
//
//   node scripts/atlassian-probe.mjs                 Confluence only
//   node scripts/atlassian-probe.mjs --jira          also Jira project RT
//   node scripts/atlassian-probe.mjs --env ../.env.local
//
// Needs Node 18 or later. No packages.

import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const args = process.argv.slice(2);
const envPath = args.includes("--env") ? args[args.indexOf("--env") + 1] : ".env.local";
const withJira = args.includes("--jira");
const JIRA_PROJECT = "RT";

let envText;
try {
  envText = readFileSync(envPath, "utf8");
} catch {
  console.log(`Cannot read ${envPath}. Run from the project folder or pass --env <path>.`);
  process.exit(1);
}
const env = Object.fromEntries(
  envText
    .split(/\r?\n/)
    .filter((line) => /^[A-Z0-9_]+=/.test(line))
    .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
);

const site = (env.CONFLUENCE_BASE_URL || "https://nordsec.atlassian.net").trim().replace(/\/+$/, "").replace(/\/wiki$/, "");
const email = (env.CONFLUENCE_EMAIL || "").trim();
const key = env.CONFLUENCE_API_TOKEN || "";
const pageId = (env.CONFLUENCE_ROOT_PAGE || "").match(/(\d{6,})/)?.[1];

const problems = [];
if (!email) problems.push("CONFLUENCE_EMAIL is empty");
if (!key) problems.push("CONFLUENCE_API_TOKEN is empty");
if (!pageId) problems.push("CONFLUENCE_ROOT_PAGE has no page ID");
if (/^["']|["']$/.test(key)) problems.push("the key is wrapped in quotes");
if (/\s/.test(key)) problems.push("the key contains a space or line break");
if (problems.length) {
  console.log(`Cannot run: ${problems.join("; ")} (in ${envPath}).`);
  process.exit(1);
}

const kind = key.startsWith("ATSTT") ? "scoped / service-account key" : key.startsWith("ATATT") ? "classic key" : "unknown kind";
console.log("Settings");
console.log(`  site         ${site}`);
console.log(`  email        ${email}`);
console.log(`  key          ${key.length} characters, ${kind}, fingerprint ${createHash("sha256").update(key).digest("hex").slice(0, 8)}`);
console.log(`  page         ${pageId}`);

const tenant = await fetch(`${site}/_edge/tenant_info`).then((r) => r.json()).catch(() => null);
if (!tenant?.cloudId) {
  console.log(`\nCould not look up the cloud ID at ${site}/_edge/tenant_info. Check CONFLUENCE_BASE_URL.`);
  process.exit(1);
}
const confluenceGw = `https://api.atlassian.com/ex/confluence/${tenant.cloudId}`;
const jiraGw = `https://api.atlassian.com/ex/jira/${tenant.cloudId}`;
console.log(`  cloud ID     ${tenant.cloudId}\n`);

const basic = (secret) => "Basic " + Buffer.from(`${email}:${secret}`).toString("base64");
const REAL = basic(key);
const FAKE = basic("ATSTTnotarealkey");

const checks = [
  { name: "Page, site address", url: `${site}/wiki/api/v2/pages/${pageId}`, auth: REAL, place: "site" },
  { name: "Page, gateway", url: `${confluenceGw}/wiki/api/v2/pages/${pageId}`, auth: REAL },
  { name: "Ancestors, gateway", url: `${confluenceGw}/wiki/api/v2/pages/${pageId}/ancestors`, auth: REAL },
  { name: "Children, gateway", url: `${confluenceGw}/wiki/api/v2/pages/${pageId}/children?limit=3`, auth: REAL },
  { name: "Control: made-up key", url: `${confluenceGw}/wiki/api/v2/pages/${pageId}`, auth: FAKE, control: true },
];
if (withJira)
  checks.push(
    { name: `Jira project ${JIRA_PROJECT}`, url: `${jiraGw}/rest/api/3/project/${JIRA_PROJECT}`, auth: REAL },
    {
      name: `Jira one ${JIRA_PROJECT} issue`,
      url: `${jiraGw}/rest/api/3/search/jql?jql=${encodeURIComponent(`project = ${JIRA_PROJECT}`)}&maxResults=1&fields=summary`,
      auth: REAL,
    },
    {
      name: `Jira rights in ${JIRA_PROJECT}`,
      url: `${jiraGw}/rest/api/3/mypermissions?projectKey=${JIRA_PROJECT}&permissions=BROWSE_PROJECTS,ADD_COMMENTS,CREATE_ISSUES,EDIT_ISSUES`,
      auth: REAL,
      rights: true,
    },
  );

function verdict(check, status, category, body) {
  if (check.control) return status === 404 || status === 401 ? "expected: a bad key is turned away" : `unexpected ${status} for a made-up key`;
  if (status === 200) return "OK";
  if (check.place === "site" && kind.startsWith("scoped") && status === 401)
    return "expected: service-account keys only work through api.atlassian.com";
  if (category === "FAILURE_CLIENT_SCOPE_CHECK" || /scope does not match/.test(body)) return "STOP: the key lacks the scope for this call";
  if (category === "FAILURE_CLIENT_AUTH_MISMATCH") return "STOP: the key is not accepted for this kind of call";
  if (status === 401) return "STOP: key or email rejected";
  if (status === 403) return "STOP: key accepted, but the account lacks permission here";
  if (status === 404) return "STOP: not visible to this account (missing space/project permission, or wrong ID)";
  return `unexpected ${status}`;
}

const results = [];
for (const check of checks) {
  let status = 0, category = "", body = "";
  try {
    const res = await fetch(check.url, { headers: { Authorization: check.auth, Accept: "application/json" }, signal: AbortSignal.timeout(20000) });
    status = res.status;
    category = res.headers.get("x-failure-category") || "";
    body = await res.text();
  } catch (err) {
    body = err.message;
  }
  const result = { ...check, status, category, body, verdict: status ? verdict(check, status, category, body) : `network error: ${body}` };
  results.push(result);

  console.log(`${result.verdict.startsWith("STOP") ? "✕" : "✓"} ${check.name}`);
  console.log(`    HTTP ${status}${category ? `, ${category}` : ""}: ${result.verdict}`);
  if (status === 200) {
    const data = JSON.parse(body);
    if (data.title) console.log(`    title: ${data.title}`);
    if (Array.isArray(data.results)) console.log(`    ${data.results.length} item(s): ${data.results.map((r) => r.title ?? r.id).join(", ")}`);
    if (data.key && data.name) console.log(`    project: ${data.key} ${data.name}`);
    if (Array.isArray(data.issues)) console.log(`    issues readable: ${data.issues.map((i) => i.key).join(", ") || "none"}`);
    if (check.rights)
      for (const [right, v] of Object.entries(data.permissions ?? {})) console.log(`    ${v.havePermission ? "yes" : "no "}  ${right}`);
  } else if (!result.verdict.startsWith("expected")) {
    console.log(`    reply: ${body.replace(/<style[\s\S]*?<\/style>/g, "").replace(/\s+/g, " ").slice(0, 160)}`);
  }
}

const firstStop = results.find((r) => r.verdict.startsWith("STOP"));
console.log("\nResult");
if (!firstStop) console.log("  Everything the tool needs works.");
else {
  console.log(`  First failing check: ${firstStop.name}. ${firstStop.verdict.replace("STOP: ", "")}.`);
  process.exitCode = 1;
}
