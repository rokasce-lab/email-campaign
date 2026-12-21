import { eq } from "drizzle-orm";
import { rulesFor, type NamingRules } from "@/lib/rules/team-rules";
import { reportingLink, type ReportingLink } from "@/lib/reporting";
import { db } from "@/server/db";
import { brazeBlocks, brazeCanvases, brazeTemplates, campaigns } from "@/server/db/schema";
import { currentSpec } from "@/server/actions/copy";
import { appCopyUploadEnabled, appVariablesFor, type AppVariable } from "./app-block";
import { canvasCopyEnabled } from "./canvas";
import { getConfig } from "@/server/config";
import { brazeConfig, brazeWorkspaces, type BrazeTarget } from "./client";
import { emailTemplatesUrlFor } from "./dashboard";
import { brazeResultsEnabled, resultsView, type ResultsView } from "./results";

/**
 * Where a campaign stands in Braze and in reporting, from what the app has
 * recorded. Nothing here calls Braze, so the Output screen opens at once.
 */
export type WorkspaceStatus = {
  target: BrazeTarget;
  name: string;
  /** Set when the workspace's settings are wrong; nothing else is filled in then. */
  error: string | null;
  emails: {
    count: number;
    at: string;
    /** Each uploaded template; `url` is null until the workspace's dashboard address is set. */
    templates: Array<{ name: string; id: string; url: string | null }>;
  } | null;
  appCopy: { blockName: string; at: string } | null;
  canvas: { id: string; name: string; at: string } | null;
  /** The template types with a template Canvas in this workspace, for starting the campaign's Canvas. */
  templates: Array<{ name: string; canvasId: string }>;
};

export type BrazeStatus = {
  workspaces: WorkspaceStatus[];
  /** The variables the app-copy block defines, for whoever builds the Canvas steps. */
  variables: Array<Omit<AppVariable, "text">>;
  canCopyCanvas: boolean;
  canUploadAppCopy: boolean;
  /** The team's naming rules, for checking a Canvas copy's name before it is made. */
  naming: NamingRules | null;
  /** null when no dashboard is configured. */
  reporting: ReportingLink | null;
  /** The Canvas's numbers as last read from Braze; null while BRAZE_RESULTS is off. */
  results: ResultsView | null;
};

const latest = (dates: Date[]): string => new Date(Math.max(...dates.map((d) => d.getTime()))).toISOString();

export async function brazeStatus(campaignId: string): Promise<BrazeStatus> {
  const [campaign, spec, templates, blocks, canvases, variables, config, results] = await Promise.all([
    db.query.campaigns.findFirst({ where: eq(campaigns.id, campaignId) }),
    currentSpec(campaignId),
    db.query.brazeTemplates.findMany({ where: eq(brazeTemplates.campaignId, campaignId) }),
    db.query.brazeBlocks.findMany({ where: eq(brazeBlocks.campaignId, campaignId) }),
    db.query.brazeCanvases.findMany({ where: eq(brazeCanvases.campaignId, campaignId) }),
    appVariablesFor(campaignId),
    getConfig(),
    brazeResultsEnabled() ? resultsView(campaignId) : null,
  ]);

  const workspaces = brazeWorkspaces().map((w): WorkspaceStatus => {
    const braze = brazeConfig(w.target);
    if ("error" in w || !braze || "error" in braze)
      return { target: w.target, name: w.target === "uat" ? "Braze" : "Braze production", error: "error" in w ? w.error : "Not configured.", emails: null, appCopy: null, canvas: null, templates: [] };
    const mine = templates.filter((t) => t.workspace === braze.workspaceId);
    const block = blocks.find((b) => b.workspace === braze.workspaceId);
    const canvas = canvases.find((c) => c.workspace === braze.workspaceId);
    return {
      target: w.target,
      name: w.name,
      error: null,
      emails: mine.length
        ? {
            count: mine.length,
            at: latest(mine.map((t) => t.uploadedAt)),
            templates: mine.map((t) => ({ name: t.templateName, id: t.templateId, url: emailTemplatesUrlFor(w.target, t.templateName) })),
          }
        : null,
      appCopy: block ? { blockName: block.blockName, at: block.uploadedAt.toISOString() } : null,
      canvas: canvas ? { id: canvas.canvasId, name: canvas.canvasName, at: canvas.linkedAt.toISOString() } : null,
      templates: config.canvasTemplates
        .map((t) => ({ name: t.name, canvasId: w.target === "uat" ? t.uat : t.production }))
        .filter((t) => t.canvasId !== ""),
    };
  });

  // Reporting follows the Canvas that sends to customers: production's when linked.
  const canvas = [...workspaces].reverse().find((w) => w.canvas)?.canvas ?? null;
  return {
    workspaces,
    variables: variables.map(({ text: _text, ...v }) => v),
    canCopyCanvas: canvasCopyEnabled(),
    canUploadAppCopy: appCopyUploadEnabled(),
    naming: rulesFor(config.teamRules, campaign?.workstreamId).naming,
    reporting: reportingLink(process.env.REPORTING_DASHBOARD_URL, {
      canvas_id: canvas?.id,
      canvas_name: canvas?.name,
      campaign_slug: campaign?.slug,
      campaign_name: spec?.details.campaignName.trim() || campaign?.name,
      jira_key: spec?.details.jiraKey,
    }),
    results,
  };
}
