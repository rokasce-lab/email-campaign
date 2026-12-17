/**
 * The link from a campaign to its numbers.
 *
 * Reporting is one dashboard filtered per campaign, not a dashboard made per
 * campaign: REPORTING_DASHBOARD_URL holds the dashboard's address with
 * placeholders where its filters go, and each campaign fills them in.
 *
 *   https://looker.example.com/dashboards/123?Canvas+ID={canvas_id}&UTM+Campaign={campaign_slug}
 */
export const REPORTING_FIELDS = ["canvas_id", "canvas_name", "campaign_slug", "campaign_name", "jira_key"] as const;
export type ReportingField = (typeof REPORTING_FIELDS)[number];

const LABELS: Record<ReportingField, string> = {
  canvas_id: "a linked Canvas",
  canvas_name: "a linked Canvas",
  campaign_slug: "the campaign slug",
  campaign_name: "the campaign name",
  jira_key: "the Jira ticket",
};

export type ReportingLink =
  | { url: string }
  /** The dashboard is set up but this campaign lacks something its address needs. */
  | { waitingFor: string[] }
  | { error: string };

/** null when no dashboard is configured. */
export function reportingLink(
  template: string | undefined,
  values: Partial<Record<ReportingField, string | null>>,
): ReportingLink | null {
  const t = template?.trim();
  if (!t) return null;
  if (!/^https:\/\//.test(t)) return { error: "REPORTING_DASHBOARD_URL must start with https://." };
  const used = [...t.matchAll(/\{([a-z_]+)\}/g)].map((m) => m[1]);
  const unknown = used.filter((u) => !(REPORTING_FIELDS as readonly string[]).includes(u));
  if (unknown.length)
    return { error: `REPORTING_DASHBOARD_URL names ${unknown.map((u) => `{${u}}`).join(", ")}. It can use ${REPORTING_FIELDS.map((f) => `{${f}}`).join(", ")}.` };
  const waitingFor = [...new Set((used as ReportingField[]).filter((f) => !values[f]?.trim()).map((f) => LABELS[f]))];
  if (waitingFor.length) return { waitingFor };
  return { url: t.replace(/\{([a-z_]+)\}/g, (_, f: ReportingField) => encodeURIComponent(values[f]!.trim())) };
}
