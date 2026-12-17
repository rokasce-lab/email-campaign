import { adfToText } from "@/lib/adf-text";
import type { JiraEpic, JiraRead } from "@/lib/jira-epic";
import { atlassianCloudId } from "@/server/atlassian-site";
import { assembleSources, type JiraComment, type JiraSources, type JiraTask } from "@/lib/jira-sources";

/**
 * The one way the app reads Jira: one issue at a time, GET only, and only in
 * the project JIRA_PROJECT. The project is checked before any network call.
 * Configured by JIRA_SITE_URL, JIRA_EMAIL, JIRA_API_TOKEN, JIRA_PROJECT and,
 * optionally, JIRA_CLOUD_ID.
 */
type Config = { site: string; email: string; token: string; project: string; cloudId: string | null };

const FIELDS = "summary,status,assignee,labels,description,duedate,customfield_10067,updated";

/** Where each token kind is accepted. Scoped service-account tokens get 401 on the site address. */
const TOKEN_KINDS = [
  { prefix: "ATSTT", base: (_: Config, cloudId: string) => `https://api.atlassian.com/ex/jira/${cloudId}` },
  { prefix: "ATATT", base: (c: Config) => c.site },
] as const;

export function jiraConfig(): Config | { error: string } | null {
  const site = process.env.JIRA_SITE_URL?.trim().replace(/\/+$/, "");
  const email = process.env.JIRA_EMAIL?.trim();
  const token = process.env.JIRA_API_TOKEN?.trim();
  const project = process.env.JIRA_PROJECT?.trim().toUpperCase();
  if (!site || !email || !token) return null;
  if (!/^https:\/\/[a-z0-9-]+\.atlassian\.net$/.test(site))
    return { error: `JIRA_SITE_URL must look like https://<site>.atlassian.net, got ${site}` };
  if (!project) return { error: "Set JIRA_PROJECT to the project key. Only that project is read." };
  if (!/^[A-Z][A-Z0-9]+$/.test(project)) return { error: `JIRA_PROJECT must be a project key such as RT, got ${project}` };
  return { site, email, token, project, cloudId: process.env.JIRA_CLOUD_ID?.trim() || null };
}

async function cloudIdFor(config: Config): Promise<string | { error: string }> {
  return (await atlassianCloudId(config.site, config.cloudId)) ?? {
    error: "Jira's site id could not be looked up. Set JIRA_CLOUD_ID to skip the lookup.",
  };
}

type Ready = { config: Config; key: string; base: string };

/** Config, key and token checks shared by every read, all before any issue request. */
async function ready(pasted: string): Promise<Ready | { ok: false; error: string }> {
  const config = jiraConfig();
  if (!config) return { ok: false, error: "Jira isn't connected." };
  if ("error" in config) return { ok: false, error: config.error };
  const key = pasted.trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9]+-\d+$/.test(key)) return { ok: false, error: `"${pasted.trim()}" is not a Jira key like ${config.project}-123.` };
  if (!key.startsWith(`${config.project}-`)) return { ok: false, error: `Only ${config.project}-… tickets are read.` };

  const kind = TOKEN_KINDS.find((k) => config.token.startsWith(k.prefix));
  if (!kind) return { ok: false, error: "JIRA_API_TOKEN is not a kind of Atlassian token this app knows (ATSTT… or ATATT…)." };
  const cloudId = kind.prefix === "ATSTT" ? await cloudIdFor(config) : "";
  if (typeof cloudId !== "string") return { ok: false, ...cloudId };
  return { config, key, base: kind.base(config, cloudId) };
}

async function get({ config, base }: Ready, path: string, what: string): Promise<{ ok: true; json: unknown } | { ok: false; error: string }> {
  let res: Response;
  try {
    res = await fetch(`${base}${path}`, {
      method: "GET",
      headers: {
        authorization: `[REDACTED]`${config.email}:${config.token}`).toString("base64")}`,
        accept: "application/json",
        "accept-language": "en",
      },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (e) {
    return { ok: false, error: e instanceof Error && e.name === "TimeoutError" ? "Jira took too long to answer." : "Jira couldn't be reached." };
  }
  if (!res.ok) return { ok: false, error: await refusal(res, what) };
  return { ok: true, json: await res.json().catch(() => null) };
}

export async function fetchJiraIssue(pasted: string): Promise<JiraRead> {
  const r = await ready(pasted);
  if ("ok" in r) return r;
  const res = await get(r, `/rest/api/3/issue/${r.key}?fields=${FIELDS}`, r.key);
  if (!res.ok) return res;
  const epic = parseIssue(res.json, r.key, r.config.site);
  return epic ? { ok: true, epic } : { ok: false, error: `Jira's answer for ${r.key} was not shaped as expected.` };
}

const CHILD_FIELDS = "summary,status,created,description,comment";
const CHILD_PAGE = 50;
const CHILD_PAGES = 4;

/**
 * The epic and every task under it (`parent = key`), each with its description
 * and comments. GET only, same project check as a single issue.
 */
export async function fetchJiraEpicSources(pasted: string): Promise<({ ok: true } & JiraSources) | { ok: false; error: string }> {
  const r = await ready(pasted);
  if ("ok" in r) return r;
  const own = await get(r, `/rest/api/3/issue/${r.key}?fields=${FIELDS},comment`, r.key);
  if (!own.ok) return own;
  const epic = parseIssue(own.json, r.key, r.config.site);
  if (!epic) return { ok: false, error: `Jira's answer for ${r.key} was not shaped as expected.` };

  const tasks: JiraTask[] = [];
  let token: string | null = null;
  for (let page = 0; page < CHILD_PAGES; page++) {
    const jql = encodeURIComponent(`parent = ${r.key} ORDER BY created ASC`);
    const next = token ? `&nextPageToken=${encodeURIComponent(token)}` : "";
    const res = await get(r, `/rest/api/3/search/jql?jql=${jql}&maxResults=${CHILD_PAGE}&fields=${CHILD_FIELDS}${next}`, r.key);
    if (!res.ok) return res;
    const body = res.json as { issues?: unknown; nextPageToken?: unknown; isLast?: unknown } | null;
    for (const issue of Array.isArray(body?.issues) ? body.issues : []) {
      const task = parseTask(issue, r.config);
      if (task) tasks.push(task);
    }
    token = typeof body?.nextPageToken === "string" && body.isLast !== true ? body.nextPageToken : null;
    if (!token) break;
  }
  return { ok: true, ...assembleSources(epic, parseComments(own.json), tasks) };
}

async function refusal(res: Response, key: string): Promise<string> {
  if (res.status === 401) {
    const body = await res.text().catch(() => "");
    return /scope does not match/i.test(body)
      ? "The Jira key doesn't have Jira read scope. Ask an admin to add it."
      : "Jira rejected the key or the email. Check JIRA_EMAIL and JIRA_API_TOKEN.";
  }
  if (res.status === 403) return "The Jira key has no permission on this project.";
  if (res.status === 404) return `${key} was not found, or the key can't see it.`;
  return `Jira answered HTTP ${res.status}.`;
}

const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/** The boundary: raw Jira JSON in, a JiraEpic or null out. */
export function parseIssue(json: unknown, key: string, site: string): JiraEpic | null {
  const f = (json as { fields?: Record<string, any> } | null)?.fields;
  if (!f || typeof f.summary !== "string") return null;
  const category = f.status?.statusCategory?.key;
  return {
    key,
    url: `${site}/browse/${key}`,
    summary: f.summary,
    status: {
      name: str(f.status?.name) ?? "Unknown",
      category: category === "new" || category === "done" ? category : "indeterminate",
    },
    assignee: str(f.assignee?.displayName),
    labels: Array.isArray(f.labels) ? f.labels.filter((l: unknown): l is string => typeof l === "string") : [],
    dueDate: str(f.duedate),
    activityEndDate: str(f.customfield_10067),
    description: adfToText(f.description),
    updated: str(f.updated) ?? "",
  };
}

export function parseComments(json: unknown): JiraComment[] {
  const list = (json as { fields?: { comment?: { comments?: unknown } } } | null)?.fields?.comment?.comments;
  return (Array.isArray(list) ? list : []).flatMap((c: { body?: unknown; created?: unknown }) => {
    const text = adfToText(c?.body).trim();
    return text ? [{ created: str(c.created) ?? "", text }] : [];
  });
}

/** A child issue, or null when it is not shaped like one or is outside the project. */
export function parseTask(json: unknown, config: { site: string; project: string }): JiraTask | null {
  const key = (json as { key?: unknown } | null)?.key;
  if (typeof key !== "string" || !key.startsWith(`${config.project}-`)) return null;
  const f = (json as { fields?: Record<string, any> }).fields;
  if (!f || typeof f.summary !== "string") return null;
  return {
    key,
    url: `${config.site}/browse/${key}`,
    summary: f.summary,
    status: str(f.status?.name) ?? "Unknown",
    created: str(f.created) ?? "",
    description: adfToText(f.description),
    comments: parseComments(json),
  };
}
