import { atlassianCloudId, isScopedToken } from "@/server/atlassian-site";

/**
 * DEMO. The one way the app reads Confluence: one page at a time, by id, and
 * nothing else. Configured by CONFLUENCE_BASE_URL (https://<site>.atlassian.net),
 * CONFLUENCE_EMAIL, CONFLUENCE_API_TOKEN and CONFLUENCE_ROOT_PAGE: the page
 * whose tree is the knowledge base. A page is read only if it is that page or
 * sits under it, and that is checked before its body is asked for. Read-only:
 * there is no call here that writes.
 */
export type ConfluencePage = { id: string; title: string; version: number | null; html: string };

type Config = { base: string; token: string; auth: string; root: string };

/** null when Confluence isn't configured; an error when it is, wrongly. */
export function confluenceConfig(): Config | { error: string } | null {
  const base = process.env.CONFLUENCE_BASE_URL?.trim().replace(/\/+$/, "").replace(/\/wiki$/, "");
  const email = process.env.CONFLUENCE_EMAIL?.trim();
  const token = process.env.CONFLUENCE_API_TOKEN?.trim();
  const rootSetting = process.env.CONFLUENCE_ROOT_PAGE?.trim();
  if (!base || !email || !token) return null;
  if (!/^https:\/\/[a-z0-9-]+\.atlassian\.net$/.test(base))
    return { error: `CONFLUENCE_BASE_URL must look like https://<site>.atlassian.net, got ${base}` };
  if (!rootSetting) return { error: "Set CONFLUENCE_ROOT_PAGE to the knowledge base page. Only it and the pages under it are read." };
  const root = pageIdFrom(rootSetting);
  if (!root) return { error: `CONFLUENCE_ROOT_PAGE must be a page id or address, got ${rootSetting}` };
  return { base, token, auth: Buffer.from(`${email}:${token}`).toString("base64"), root };
}

/** The page id in what someone pasted: the id itself, or a page's address. */
export function pageIdFrom(pasted: string): string | null {
  const text = pasted.trim();
  if (/^\d+$/.test(text)) return text;
  return text.match(/\/pages\/(?:viewpage\.action\?pageId=)?(\d+)/)?.[1] ?? text.match(/[?&]pageId=(\d+)/)?.[1] ?? null;
}

export async function fetchConfluencePage(pasted: string): Promise<ConfluencePage | { error: string }> {
  const config = confluenceConfig();
  if (!config) return { error: "Confluence isn't connected. Set CONFLUENCE_BASE_URL, CONFLUENCE_EMAIL, CONFLUENCE_API_TOKEN and CONFLUENCE_ROOT_PAGE." };
  if ("error" in config) return config;
  const id = pageIdFrom(pasted);
  if (!id) return { error: `"${pasted}" is not a Confluence page id or address.` };

  if (id !== config.root) {
    const under = await isUnderRoot(config, id);
    if (typeof under !== "boolean") return under;
    if (!under) return { error: `Page ${id} is not under the knowledge base page, so it is not read.` };
  }

  const read = await get(config, `pages/${id}?body-format=storage`, id);
  if ("error" in read) return read;
  const body = read.json as {
    title?: unknown;
    version?: { number?: unknown };
    body?: { storage?: { value?: unknown } };
  } | null;
  const html = body?.body?.storage?.value;
  if (typeof html !== "string") return { error: `Confluence's answer for page ${id} had no body.` };
  return {
    id,
    title: typeof body?.title === "string" ? body.title : `Page ${id}`,
    version: typeof body?.version?.number === "number" ? body.version.number : null,
    html,
  };
}

/**
 * Walks up parentId through page reads without bodies. Confluence's ancestors
 * route needs a token scope that page reads don't, so it is not used.
 */
async function isUnderRoot(config: Config, id: string): Promise<boolean | { error: string }> {
  let at = id;
  for (let depth = 0; depth < 50; depth++) {
    const read = await get(config, `pages/${at}`, at);
    if ("error" in read) return read;
    const page = read.json as { parentId?: unknown; parentType?: unknown } | null;
    if (page?.parentId == null || page.parentType !== "page") return false;
    at = String(page.parentId);
    if (at === config.root) return true;
  }
  return false;
}

export type KnowledgePage = { id: string; title: string; version: number | null };

/** Every page under the knowledge base page, not the page itself, with each one's current version; no bodies are read. */
export async function listKnowledgePages(limit = 100): Promise<KnowledgePage[] | { error: string }> {
  const config = confluenceConfig();
  if (!config) return { error: "Confluence isn't connected." };
  if ("error" in config) return config;
  const pages: KnowledgePage[] = [];
  const queue = [config.root];
  while (queue.length > 0 && pages.length < limit) {
    const id = queue.shift()!;
    // The knowledge base page itself is the team's working notes; its rules live in the pages under it.
    if (id !== config.root) {
      const read = await get(config, `pages/${id}`, id);
      if ("error" in read) return read;
      const page = read.json as { title?: unknown; version?: { number?: unknown } } | null;
      pages.push({
        id,
        title: typeof page?.title === "string" ? page.title : `Page ${id}`,
        version: typeof page?.version?.number === "number" ? page.version.number : null,
      });
    }
    const children = await get(config, `pages/${id}/children?limit=250`, id);
    if ("error" in children) return children;
    for (const child of (children.json as { results?: { id?: unknown }[] } | null)?.results ?? [])
      if (child.id != null) queue.push(String(child.id));
  }
  return pages;
}

/** Where the token is accepted: a scoped (ATSTT…) token only through Atlassian's API gateway. */
async function apiBase(config: Config): Promise<string | { error: string }> {
  if (!isScopedToken(config.token)) return config.base;
  const cloudId = await atlassianCloudId(config.base);
  return cloudId ? `https://api.atlassian.com/ex/confluence/${cloudId}` : { error: "Confluence's site id could not be looked up." };
}

async function get(config: Config, route: string, id: string): Promise<{ json: unknown } | { error: string }> {
  const base = await apiBase(config);
  if (typeof base !== "string") return base;
  let res: Response;
  try {
    res = await fetch(`${base}/wiki/api/v2/${route}`, {
      headers: { authorization: `[REDACTED]`, accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (e) {
    return { error: e instanceof Error && e.name === "TimeoutError" ? "Confluence took too long to answer." : "Confluence couldn't be reached." };
  }
  if (res.status === 404) return { error: `Confluence has no page ${id}, or this account can't see it.` };
  if (res.status === 401 || res.status === 403) return { error: `Confluence refused the sign-in (HTTP ${res.status}). Check the email, the API token and its scopes.` };
  if (!res.ok) return { error: `Confluence answered HTTP ${res.status}.` };
  return { json: await res.json().catch(() => null) };
}
