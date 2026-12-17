import { briefCompleteness, type BriefPayload } from "@/lib/schemas/brief";
import type { NamingRules } from "@/lib/rules/team-rules";
import { templateKeyOf } from "@/lib/email-layout";
import { detailsGaps, emailLayoutOf, type Gap } from "./rules";
import { campaignSpec, nothingBuilt, type CampaignSpec } from "./schema";
import type { TemplateKitId } from "@/lib/template-kits";
import { visualsGaps } from "./visuals";

export type BriefVersionContent = {
  payload: BriefPayload;
  spec: CampaignSpec | null;
};

/**
 * A stored version as the app reads it: the spec is parsed, so a row saved
 * before a field existed gets its default. Where the spec names an email
 * template, the brief's key is read from it: the key stored with the brief was
 * worked out when it was saved, and a spec pick whose layout changed since
 * (Spot image, now spot right) keeps the old key until the next save.
 */
export function parseBriefVersion(row: { payload: BriefPayload; spec: unknown }): BriefVersionContent {
  const spec = row.spec == null ? null : campaignSpec.parse(row.spec);
  const layout = spec && emailLayoutOf(spec.details);
  return { payload: layout ? { ...row.payload, templateKey: templateKeyOf(layout) } : row.payload, spec };
}

/** What still blocks a step: the details sign-off, the move to preview, and the hand-over to the copywriter. */
export type StepGaps = { details: string[]; visuals: string[]; preview: string[] };

const asLabels = (gaps: Gap[]) => gaps.map((g) => g.message.replace(/\.$/, ""));

/**
 * What still blocks a campaign, as short labels. The one place that picks the
 * rule set: a version written from the mind-map form is judged by the spec,
 * an older one by the brief it was typed into, which has no step 2 form.
 */
export function campaignGaps(
  version: BriefVersionContent | null,
  knownTemplateKeys: string[],
  naming: NamingRules | null,
  kit: TemplateKitId,
): StepGaps {
  if (!version) return { details: ["Brief not started"], visuals: [], preview: [] };
  if (version.spec) {
    const unbuilt = nothingBuilt(version.spec);
    return {
      details: asLabels(detailsGaps(version.spec, naming, kit)),
      visuals: asLabels(visualsGaps(version.spec)),
      preview: unbuilt ? [unbuilt] : [],
    };
  }
  return { details: briefCompleteness(version.payload, { knownTemplateKeys }), visuals: [], preview: [] };
}
