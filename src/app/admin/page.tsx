import { redirect } from "next/navigation";
import { Shell } from "@/components/shell";
import { AdminPanels } from "@/components/admin-panels";
import { getCurrentUser, ROLE_LABELS } from "@/server/auth";
import { getConfig } from "@/server/config";
import { listDisclaimers, listExamples, promotableCampaigns } from "@/server/actions/admin";
import { listUsers } from "@/server/actions/users";
import { listWorkstreams } from "@/server/actions/campaigns";
import { listTeamRulesVersions } from "@/server/actions/rules";
import { reviewReasonSummary, ruleNoiseReport } from "@/server/actions/rule-reports";
import { SHELL_BLOCKS } from "@/server/templates/blocks";
import { confluenceConfig } from "@/server/knowledge/confluence";
import { jiraConfig } from "@/server/jira/client";

export const dynamic = "force-dynamic";

/** The period the rule noise report opens on. */
const NOISE_DAYS = 90;

/**
 * Config-as-content, with an owner.
 *
 * The charter, the guardrail limits and both lexicons belong to the copy
 * editor; the disclaimer library belongs to legal. None of them should need an
 * engineer, and until now all of them did.
 */
export default async function AdminPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (user.role !== "admin" && user.role !== "copywriter")
    return (
      <Shell breadcrumb="Admin">
        <p className="card p-6 bodySm text-tertiary">
          Settings are limited to admins and the copy editor.
        </p>
      </Shell>
    );

  const [config, disclaimerRows, examples, campaigns, userRows, productRows, rulesVersions, noise, reasons] = await Promise.all([
    getConfig(),
    user.role === "admin" ? listDisclaimers() : Promise.resolve([]),
    listExamples(),
    promotableCampaigns(),
    user.role === "admin" ? listUsers() : Promise.resolve([]),
    user.role === "admin" ? listWorkstreams() : Promise.resolve([]),
    user.role === "admin" ? listTeamRulesVersions() : Promise.resolve([]),
    user.role === "admin" ? ruleNoiseReport(NOISE_DAYS) : Promise.resolve([]),
    user.role === "admin" ? reviewReasonSummary() : Promise.resolve([]),
  ]);

  return (
    <Shell breadcrumb="Admin">
      <div>
        <h1 className="headingSm">Settings</h1>
        <p className="mt-1 bodySm text-tertiary">
          {user.role === "admin"
            ? "Changes take effect on the next save, draft or render — no deploy. Every change is recorded in the event log."
            : "The voice charter and the example library are yours to keep. The rest is set by an admin."}
        </p>
      </div>

      <p className="bodyXs text-tertiary">{jiraStatus()}</p>

      <AdminPanels
        isAdmin={user.role === "admin"}
        config={{
          voiceCharter: config.voiceCharter,
          visualRules: config.visualRules,
          footerSnippet: config.footerSnippet,
          publicAssetBaseUrl: config.publicAssetBaseUrl,
          limits: config.limits,
          lexicons: config.lexicons,
          tokenAllowlist: config.tokenAllowlist,
          canvasTemplates: config.canvasTemplates,
          // The page also opens for the copy editor, who has no business with these addresses.
          brazeTestUsers: user.role === "admin" ? config.brazeTestUsers : [],
          shellBlocks: SHELL_BLOCKS,
          shellBlocksOff: config.shellBlocksOff,
          teamRules: config.teamRules,
          teamRulesVersions: rulesVersions,
          teamIconUrls: config.teamIconUrls,
          confluenceConnected: (() => {
            const c = confluenceConfig();
            return Boolean(c) && !(c && "error" in c);
          })(),
        }}
        disclaimers={disclaimerRows.map((d) => ({
          id: d.id,
          label: d.label,
          text: d.text,
          active: d.active,
          versionNo: d.versionNo,
        }))}
        examples={examples.map((e) => ({
          id: e.id,
          label: e.label,
          quality: e.quality,
          source: e.source,
          active: e.active,
          workstreamName: e.workstreamName,
          touchpointKey: e.touchpointKey,
          variantKey: e.variantKey,
          block: e.block,
        }))}
        campaigns={campaigns.map((c) => ({ id: c.id, name: c.name }))}
        users={userRows}
        products={productRows.map((p) => ({ id: p.id, name: p.name, slug: p.slug, templateKit: p.templateKit, dpAttribute: p.dpAttribute }))}
        roles={Object.entries(ROLE_LABELS).map(([value, label]) => ({
          value,
          label,
        }))}
        currentUserId={user.id}
        reports={{ noise, noiseDays: NOISE_DAYS, reasons }}
      />
    </Shell>
  );
}

function jiraStatus(): string {
  const c = jiraConfig();
  if (!c) return "Jira: not configured. Set JIRA_SITE_URL, JIRA_EMAIL, JIRA_API_TOKEN and JIRA_PROJECT.";
  if ("error" in c) return `Jira: ${c.error}`;
  return `Jira: configured, read-only, project ${c.project} only.`;
}
