const cloudIds = new Map<string, string>();

/**
 * The Atlassian cloud id of a site such as https://team.atlassian.net, which
 * scoped (ATSTT…) tokens need: they get 401 on the site address and work only
 * through https://api.atlassian.com/ex/<product>/<cloud id>.
 */
export async function atlassianCloudId(site: string, override?: string | null): Promise<string | null> {
  const known = override || cloudIds.get(site);
  if (known) return known;
  const res = await fetch(`${site}/_edge/tenant_info`, { signal: AbortSignal.timeout(15_000) }).catch(() => null);
  const id = res?.ok ? ((await res.json().catch(() => null)) as { cloudId?: unknown } | null)?.cloudId : null;
  if (typeof id !== "string") return null;
  cloudIds.set(site, id);
  return id;
}

export const isScopedToken = (token: string) => token.startsWith("ATSTT");
