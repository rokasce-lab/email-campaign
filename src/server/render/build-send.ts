import type { EmailCopy } from "@/lib/schemas/copy";
import type { ValidationReport } from "@/lib/schemas/types";
import { assemble, chosenSubject, type AssembleResult } from "@/server/templates/assemble";
import type { Send } from "@/server/templates/sends";
import { validateRender } from "@/server/templates/validate";
import { assembleInputFor, type AssemblyContext, type ContentItem } from "./send-inputs";

/** One send's email from the given copy, with its validation report. Stores nothing. */
export function buildSend(
  ctx: AssemblyContext,
  campaignSlug: string,
  send: Send<ContentItem>,
  inputs: { templateKey: string; copy: EmailCopy; dpCopy: EmailCopy | null; disclaimer: string | null },
): { result: AssembleResult; report: ValidationReport } {
  const { brief, plan, footer, hero, spot, icons } = ctx;
  const { templateKey, copy, disclaimer } = inputs;
  const imagesArePublic = [hero, spot, ...icons]
    .filter((i) => i !== null)
    .every((i) => /^https:\/\//.test(i.slot.src) && !i.slot.src.includes("ASSET-HOST-NOT-CONFIGURED"));
  const result = assemble(assembleInputFor(ctx, send, inputs));
  const report = validateRender({
    html: result.html,
    plainText: result.plainText,
    templateKey,
    facts: brief.facts,
    // Linted as the reader sees them, not with the Liquid and tags around them.
    subject: chosenSubject(copy),
    preheader: copy.preheader.text,
    literalPrices: plan?.prices.map((p) => p.literal),
    footer,
    contentBlocks: plan ? [plan.include, plan.offerDuration].filter(Boolean) : [],
    expectedDisclaimer: disclaimer,
    campaignSlug,
    imagesArePublic,
    badge: ctx.badge,
    kit: ctx.kit,
  });
  return { result, report: { ...report, braze: result.braze } };
}
