import { layoutName } from "@/lib/email-layout";
import { emailLayoutOf } from "@/lib/spec/rules";
import { detailsContext } from "@/lib/spec/visuals";
import type { CampaignSpec } from "@/lib/spec/schema";
import type { RuleExample } from "@/lib/rules/team-rules";
import { visualExamplesBlock } from "./describe-references";
import { textModel } from "./text-model";

/**
 * The Step 2 email "Visual description", written from Campaign details so
 * nobody has to write an image prompt. "Write it for me" shows the draft for
 * the requester to edit; generation with the field left empty uses the same
 * draft as its direction.
 */
export type DescriptionInput = {
  spec: CampaignSpec;
  /** The chosen email visual type as the form shows it, e.g. "Spot illustration"; empty when none. */
  requirement: string;
  /** The product's visual guidance, or the visual rules in Settings when no page gives one. */
  visualRules: string;
  /** The product's visual examples from its page. */
  examples?: RuleExample[];
};

export type DescriptionDraft = { ok: true; text: string } | { ok: false; reason: string };

const SYSTEM = (visualRules: string, examples?: RuleExample[]) => `You write the visual description for one NordVPN retention email: \
what its image should show, for the designer and the image model. The retention team's visual rules come first:

${visualRules.trim()}${visualExamplesBlock(examples)}

Write 2 to 4 short plain sentences, under 80 words in all: the one scene or pictogram that carries the \
email's main benefit, its mood, and anything the team's rules say to add (badge, price, logo). Concrete and \
visual; no marketing slogans, no headings, no lists. Never put children in the scene. Output only the description.`;

export async function draftDescription(input: DescriptionInput): Promise<DescriptionDraft> {
  const model = textModel();
  if (!model.ok)
    return { ok: false, reason: `No text model is configured (${model.reason}). Write the description by hand, or leave it empty.` };
  const layout = emailLayoutOf(input.spec.details);
  const user = [
    layout ? `Email template: ${layoutName(layout)}.` : null,
    input.requirement ? `Visual type: ${input.requirement}.` : null,
    `Campaign details:\n${detailsContext(input.spec).map((l) => `- ${l}`).join("\n")}`,
    "Write the visual description.",
  ]
    .filter(Boolean)
    .join("\n");
  try {
    const text = (await model.ask({ system: SYSTEM(input.visualRules, input.examples), user, maxTokens: 400 })).trim();
    return text ? { ok: true, text } : { ok: false, reason: "The model returned nothing. Try again." };
  } catch (e) {
    return { ok: false, reason: `The model could not draft it: ${(e as Error).message}` };
  }
}

/** Without a model: a plain sentence from the details, so an empty description still says what the image is about. */
export function descriptionFromDetails(input: DescriptionInput): string {
  const d = input.spec.details;
  return [
    `${input.requirement || "An image"} for an email about ${d.mainTopic.trim() || d.campaignName.trim() || "the offer"}`,
    d.promotedAction.trim() && `, inviting the reader to ${d.promotedAction.trim()}`,
    d.mainTg.trim() && `, for ${d.mainTg.trim()}`,
    ".",
  ]
    .filter(Boolean)
    .join("");
}

/** The direction generation uses when the description is empty: the model's draft, or the plain sentence. */
export async function directionFromDetails(input: DescriptionInput, useModel: boolean): Promise<string> {
  const draft = useModel ? await draftDescription(input) : null;
  return draft?.ok ? draft.text : descriptionFromDetails(input);
}
