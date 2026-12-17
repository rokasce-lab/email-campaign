"use client";

import type { UserRow } from "@/server/actions/users";
import type { Lexicons, Limits } from "@/server/guardrails/lint";
import { AllowlistForm, LexiconsForm, LimitsForm } from "@/components/admin-guardrails";
import { TextSetting } from "@/components/admin-text-setting";
import { Disclaimers } from "@/components/admin-disclaimers";
import { ExampleLibrary, type ExampleRow } from "@/components/admin-examples";
import { Users } from "@/components/admin-users";
import { Tabs } from "@/components/tabs";
import { BrazeTestUsersSetting } from "@/components/admin-braze-test-users";
import { CanvasTemplatesSetting } from "@/components/admin-canvas-templates";
import { Products } from "@/components/admin-products";
import { ShellBlocksSetting } from "@/components/admin-shell-blocks";
import { TeamRulesSetting } from "@/components/admin-team-rules";
import { RuleStatesSetting } from "@/components/admin-rule-states";
import { ReviewReasonSummary, RuleNoiseReport } from "@/components/admin-rule-reports";
import type { RulesVersion } from "@/server/actions/rules";
import type { ReasonRow, RuleNoiseRow } from "@/server/rules/reports";
import { TeamIconUrlsSetting } from "@/components/admin-team-icon-urls";
import type { TeamRules } from "@/lib/rules/team-rules";
import type { BrazeTestUser } from "@/lib/braze-test-users";
import type { CanvasTemplate } from "@/lib/canvas-templates";

export function AdminPanels({
  isAdmin,
  config,
  disclaimers,
  examples,
  campaigns,
  users,
  products,
  roles,
  currentUserId,
  reports,
}: {
  isAdmin: boolean;
  config: {
    voiceCharter: string;
    visualRules: string;
    footerSnippet: string;
    publicAssetBaseUrl: string;
    limits: Limits;
    lexicons: Lexicons;
    tokenAllowlist: string[];
    canvasTemplates: CanvasTemplate[];
    brazeTestUsers: BrazeTestUser[];
    shellBlocks: string[];
    shellBlocksOff: string[];
    teamRules: TeamRules;
    teamRulesVersions: RulesVersion[];
    teamIconUrls: Partial<Record<string, string>>;
    confluenceConnected: boolean;
  };
  disclaimers: Array<{
    id: string;
    label: string;
    text: string;
    active: boolean;
    versionNo: number;
  }>;
  examples: ExampleRow[];
  campaigns: Array<{ id: string; name: string }>;
  users: UserRow[];
  products: Array<{ id: string; name: string; slug: string; templateKit: string; dpAttribute: string }>;
  roles: Array<{ value: string; label: string }>;
  currentUserId: string;
  /** Admins only: read-only counts of how the rules and the reviews are going. */
  reports: { noise: RuleNoiseRow[]; noiseDays: number; reasons: ReasonRow[] };
}) {
  const writing = (
    <>
      <TextSetting
        label="Voice charter"
        note="The first layer of every generation prompt. Written by the copy editor, not distilled by a model. A product whose knowledge-base page gives a voice uses that instead."
        settingKey="voiceCharter"
        initial={config.voiceCharter}
        rows={12}
        placeholder="How we sound: what we do, what we never do, with examples."
      />
      <ExampleLibrary examples={examples} campaigns={campaigns} />
    </>
  );

  // The copy editor sees only the writing settings, so there is nothing to tab between.
  if (!isAdmin) return <div className="mt-6 space-y-6">{writing}</div>;

  // An admin has twelve panels. Grouped by who cares about them, with the open
  // group in the URL so a link can point at, say, #people.
  return (
    <div className="mt-6">
      <Tabs
        label="Settings"
        syncHash
        tabs={[
          { id: "writing", label: "Writing", content: writing },
          {
            id: "people",
            label: "People",
            badge: users.length,
            content: <Users rows={users} roles={roles} currentUserId={currentUserId} />,
          },
          {
            id: "rules",
            label: "Rules",
            content: (
              <>
                <TeamRulesSetting rules={config.teamRules} versions={config.teamRulesVersions} products={products} confluenceConnected={config.confluenceConnected} settingsLimits={config.limits} />
                <TextSetting
                  label="Visual rules"
                  note="What the image AI is told before it plans a visual, from the team's email visuals guide. Saved empty, the guide's rules are used. A product whose knowledge-base page gives visual guidance uses that instead."
                  settingKey="visualRules"
                  initial={config.visualRules}
                  rows={14}
                />
              </>
            ),
          },
          {
            id: "products",
            label: "Products",
            badge: products.length,
            content: <Products rows={products} />,
          },
          {
            id: "guardrails",
            label: "Guardrails",
            content: (
              <>
                <RuleStatesSetting rules={config.teamRules} products={products} />
                <LimitsForm initial={config.limits} />
                <LexiconsForm initial={config.lexicons} />
                <AllowlistForm initial={config.tokenAllowlist} />
              </>
            ),
          },
          {
            id: "reports",
            label: "Reports",
            content: (
              <>
                <RuleNoiseReport initial={reports.noise} initialDays={reports.noiseDays} />
                <ReviewReasonSummary rows={reports.reasons} />
              </>
            ),
          },
          {
            id: "email",
            label: "Email output",
            content: (
              <>
                <TextSetting
                  label="Footer snippet"
                  note="Passed through to Braze verbatim, for campaigns made before the mind-map form; newer ones use the footer content block from their details. The validator checks it appears exactly once."
                  settingKey="footerSnippet"
                  initial={config.footerSnippet}
                  rows={3}
                />
                <TextSetting
                  label="Public asset base URL"
                  note="Where hosted images live. Empty means the export ships a manifest asking the developer to host them."
                  settingKey="publicAssetBaseUrl"
                  initial={config.publicAssetBaseUrl}
                  rows={1}
                  placeholder="https://cdn.example.com/email/"
                />
                <ShellBlocksSetting blocks={config.shellBlocks} initialOff={config.shellBlocksOff} />
                <Disclaimers rows={disclaimers} />
              </>
            ),
          },
          {
            id: "braze",
            label: "Braze",
            content: (
              <>
                <CanvasTemplatesSetting initial={config.canvasTemplates} />
                <BrazeTestUsersSetting initial={config.brazeTestUsers} />
                <TeamIconUrlsSetting initial={config.teamIconUrls} />
              </>
            ),
          },
        ]}
      />
    </div>
  );
}
