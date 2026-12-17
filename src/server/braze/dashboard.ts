import type { BrazeTarget } from "./client";

/**
 * Where a workspace's Braze dashboard lives, for links people open to finish a
 * job there (Inbox Vision runs only in Braze's own editor). Read per workspace
 * because UAT and production can sit on different instances.
 */
const DASHBOARD_ENV: Record<BrazeTarget, string> = {
  uat: "BRAZE_DASHBOARD_URL",
  production: "BRAZE_PROD_DASHBOARD_URL",
};

/**
 * UAT and production can share one dashboard address, and Braze then opens
 * whichever workspace was picked last. The workspace id in the path picks it.
 */
const WORKSPACE_ENV: Record<BrazeTarget, string> = {
  uat: "BRAZE_DASHBOARD_WORKSPACE_ID",
  production: "BRAZE_PROD_DASHBOARD_WORKSPACE_ID",
};

const WORKSPACE_ID = /^[a-f0-9]{24}$/;

/**
 * The email templates list. A template's own page,
 * `<list>/<workspace id>/edit/<dashboard id>` (seen 10 Dec 2026), is not linked:
 * its dashboard id differs from the id the API returns at upload, so the link
 * opens the list filtered to the template's name.
 */
const TEMPLATES_PATH = "/engagement/templates_and_media/email_templates";

const DASHBOARD_HOST = /^https:\/\/dashboard(-[a-z0-9]+)?\.braze\.(com|eu)$/;

/**
 * The email templates list filtered to one template by name, or null when no
 * valid dashboard address is set. A malformed workspace id is left out. The
 * query mirrors the list page's own filter address (seen 10 Dec 2026).
 */
export function brazeEmailTemplatesUrl(
  dashboardUrl: string | undefined,
  workspaceId: string | undefined,
  templateName: string,
): string | null {
  const base = dashboardUrl?.trim().replace(/\/+$/, "");
  if (!base || !DASHBOARD_HOST.test(base)) return null;
  const ws = workspaceId?.trim();
  const url = new URL(`${base}${TEMPLATES_PATH}${ws && WORKSPACE_ID.test(ws) ? `/${ws}` : ""}`);
  url.search = new URLSearchParams({
    start: "0",
    limit: "12",
    globalFilter: templateName,
    sortby: "last_edited",
    sortdir: "-1",
    display: "list",
  }).toString();
  return url.toString();
}

export const emailTemplatesUrlFor = (target: BrazeTarget, templateName: string): string | null =>
  brazeEmailTemplatesUrl(process.env[DASHBOARD_ENV[target]], process.env[WORKSPACE_ENV[target]], templateName);
