import { axesFor, touchpointsFor, type BriefPayload } from "@/lib/schemas/brief";
import { decodeVariantKey, variantTuples, type VariantTuple } from "@/lib/schemas/variant-key";

/**
 * What the campaign's Canvas should be, and the instruction that asks Braze's
 * assistant (BrazeAI Operator, through Operator Connect) to build it.
 *
 * Pure: the same stored details always give the same plan and the same text,
 * so the instruction can be read, tested and kept in the audit trail. The
 * assistant only wires up what the upload already put in Braze. It is told
 * each email template and content block by its exact name and is never handed
 * copy, HTML, prices, links or disclaimers to write: the signed-off copy
 * reaches the Canvas because the step uses the uploaded template, and the
 * check that follows the build reads the Canvas back to prove it.
 *
 * A Canvas variant is a value of an axis that varies the email, as in the
 * template names: the pricing axis is a branch inside each email, not a
 * variant. The details hold no split, so variants share the entrants evenly.
 */

export type CanvasPlanInput = {
  /** The workspace's name, as people see it. */
  workspace: string;
  /** Under the team's naming rules: the campaign name, as the Canvas copy is named. */
  canvasName: string;
  tags: string[];
  /** The campaign's target group, as the details describe it. */
  audience: string;
  /** How many days the offer runs; null when the details give no fixed duration. */
  offerDays: number | null;
  brief: BriefPayload;
  /** The email templates the upload created in this workspace. */
  emails: Array<{ touchpointKey: string; variantKey: string; templateName: string }>;
  /** The app-copy content block the upload created here, and its variables; null when none was uploaded. */
  appCopy: { block: string; variables: Array<{ name: string; send: string; channel: string; variant: string; label: string }> } | null;
};

export type PlanStep = {
  sendKey: string;
  send: string;
  /** The send's timing as the details give it; "" when they give none. */
  timing: string;
  /** The exact name of the uploaded email template this step sends. */
  email: string;
  /** The app messages this step sends from the app-copy block: channel, then `field: variable`. */
  app: Array<{ channel: string; fields: Array<{ label: string; variable: string }> }>;
};

export type PlanVariant = { label: string; split: number; steps: PlanStep[] };

export type CanvasPlan = {
  workspace: string;
  canvasName: string;
  tags: string[];
  audience: string;
  offerDays: number | null;
  appBlock: string | null;
  variants: PlanVariant[];
  /** What the plan leaves to a person in Braze, because the details or Braze's read-back cannot say it. */
  byHand: string[];
};

/** Why no plan can be made: a send with no uploaded email. */
export type PlanGap = { missing: string[] };

const VARIES_NOTHING = "Variant 1";
/** The UCP banner is not sent by Braze, so no Canvas step carries it. */
const NOT_IN_BRAZE = /ucp|banner/i;

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const quote = (s: string) => `"${oneLine(s).replace(/"/g, "'")}"`;

/** Even shares that add up to 100, the first variants taking the remainder. */
const evenSplit = (n: number): number[] =>
  Array.from({ length: n }, (_, i) => Math.floor(100 / n) + (i < 100 % n ? 1 : 0));

const matches = (variantKey: string, tuple: VariantTuple): boolean => {
  const own = decodeVariantKey(variantKey);
  return Object.entries(tuple).every(([axis, value]) => own[axis] === value);
};

export function canvasPlan(input: CanvasPlanInput): CanvasPlan | PlanGap {
  const axes = axesFor(input.brief);
  // As in the template names: an axis with one value varies nothing, and pricing is a branch inside the email.
  const varying = axes.filter((a) => a.values.length > 1 && a.key !== "pricing");
  const tuples = variantTuples(varying);
  const touchpoints = touchpointsFor(input.brief);
  const sends = touchpoints.filter((t) => t.scope === "touchpoint" && t.blocks.some((b) => b.kind === "email"));
  const splits = evenSplit(tuples.length);
  const missing: string[] = [];

  const variants = tuples.map((tuple, i): PlanVariant => {
    const values = varying.map((a) => a.values.find((v) => v.key === tuple[a.key])!);
    const label = values.map((v) => v.label.trim() || v.key).join(" · ") || VARIES_NOTHING;
    const steps = sends.flatMap((t): PlanStep[] => {
      const send = t.name.trim() || t.key;
      const names = [
        ...new Set(input.emails.filter((e) => e.touchpointKey === t.key && matches(e.variantKey, tuple)).map((e) => e.templateName)),
      ];
      if (names.length !== 1) {
        missing.push(
          `${send}${label === VARIES_NOTHING ? "" : ` (${label})`}: ${names.length ? `${names.length} uploaded emails, ${names.join(", ")}` : "no uploaded email"}`,
        );
        return [];
      }
      // A value's own timing wins over the send's, as the brief overrides it.
      const timing = oneLine(values.map((v) => v.timing).find((x) => x.trim()) ?? t.timing);
      const variantLabels = new Set(["", label]);
      const app = input.appCopy
        ? [...new Set(input.appCopy.variables.filter((v) => v.send === send && variantLabels.has(v.variant) && !NOT_IN_BRAZE.test(v.channel)).map((v) => v.channel))].map(
            (channel) => ({
              channel,
              fields: input.appCopy!.variables
                .filter((v) => v.send === send && variantLabels.has(v.variant) && v.channel === channel)
                .map((v) => ({ label: v.label, variable: v.name })),
            }),
          )
        : [];
      return [{ sendKey: t.key, send, timing, email: names[0], app }];
    });
    return { label, split: splits[i], steps };
  });
  if (missing.length) return { missing };

  const steps = variants[0]?.steps ?? [];
  const byHand = [
    `Set the entry audience and the entry schedule. The campaign targets: ${quote(input.audience || "not described in the details")}.`,
    ...steps
      .filter((s, i) => i > 0 && !s.timing)
      .map((s) => `Set the delay before ${s.send}: the details give no timing for it.`),
    ...touchpoints.filter((t) => t.scope === "period").map((t) => `${t.name.trim() || t.key} runs for the whole period and is not a step of this Canvas.`),
    ...(variants.length > 1 ? [`Check the split: the details give none, so each variant was asked for an even share.`] : []),
  ];
  return {
    workspace: input.workspace,
    canvasName: input.canvasName.trim(),
    tags: [...new Set(input.tags.map(oneLine).filter(Boolean))],
    audience: oneLine(input.audience),
    offerDays: input.offerDays,
    appBlock: input.appCopy?.block ?? null,
    variants,
    byHand,
  };
}

/** Each step of one variant in order, Delay steps included, as the instruction numbers them. */
export function stepsInOrder(variant: PlanVariant): Array<{ kind: "delay"; name: string; timing: string } | { kind: "message"; name: string; step: PlanStep }> {
  return variant.steps.flatMap((s, i) => [
    ...(i > 0 || s.timing ? [{ kind: "delay" as const, name: `Delay before ${s.send}`, timing: s.timing }] : []),
    { kind: "message" as const, name: s.send, step: s },
  ]);
}

const RULES = [
  "Rules for everything below:",
  "- Do not write, rewrite, translate, shorten or fill in any message content. Every message comes from an email template or a content block that already exists in this workspace: use it exactly as it is, by the exact name given.",
  "- Do not create, edit, rename or delete any email template, content block, segment, campaign or other Canvas.",
  "- Do not launch the Canvas, schedule it or send anything. Save it as a draft only.",
  "- If any part cannot be done exactly as written, leave that part undone and say so in your reply. Do not substitute anything for it.",
];

/**
 * The instruction for one job. Jobs remember nothing, so every instruction
 * carries the whole Canvas; a follow-up names the Canvas it changes and the
 * differences found, then describes the whole Canvas again.
 */
export function canvasInstruction(plan: CanvasPlan, fix?: { canvasId: string; differences: string[] }): string {
  const lines: string[] = fix
    ? [
        `Change the existing Canvas named ${quote(plan.canvasName)} (Canvas id ${fix.canvasId}) in the Braze workspace ${quote(plan.workspace)}. It is a draft: keep it a draft.`,
        "Make it match the description below exactly. A check of the Canvas against this description found these differences:",
        ...fix.differences.map((d) => `- ${oneLine(d)}`),
      ]
    : [`Build a new Canvas in the Braze workspace ${quote(plan.workspace)}, as described below, and save it as a draft.`];

  lines.push("", ...RULES, "", "Canvas:", `- Name: ${plan.canvasName}`);
  lines.push(`- Tags: ${plan.tags.length ? plan.tags.join(", ") : "none"}`);
  lines.push(`- Description: Built by Content Factory for ${plan.canvasName}.`);
  lines.push(
    "- Entry audience: do not add any segment or filter, and do not create one. A person sets the audience. For reference, the campaign targets: " +
      `${quote(plan.audience || "not described")}.`,
  );
  lines.push("- Entry schedule: leave it as Braze sets it for a new Canvas. A person sets it.");
  if (plan.offerDays) lines.push(`- The offer runs for ${plan.offerDays} days.`);

  lines.push(
    "",
    plan.variants.length === 1
      ? `Variants: one variant, named ${quote(plan.variants[0].label)}, receiving 100% of entrants.`
      : `Variants: ${plan.variants.length}, each with its own steps: ${plan.variants.map((v) => `${quote(v.label)} receiving ${v.split}%`).join(", ")} of entrants.`,
  );

  for (const variant of plan.variants) {
    lines.push("", `Steps of variant ${quote(variant.label)}, in this order, each leading to the next:`);
    stepsInOrder(variant).forEach((s, i) => {
      if (s.kind === "delay") {
        lines.push(
          `${i + 1}. Delay step named ${quote(s.name)}: ${s.timing ? `the delay is ${quote(s.timing)}.` : "the details give no timing; leave Braze's default delay for a person to set."}`,
        );
        return;
      }
      lines.push(`${i + 1}. Message step named ${quote(s.name)}:`);
      lines.push(`   - Email: use the email template named exactly ${s.step.email}, with its subject, preheader and body unchanged.`);
      for (const app of s.step.app) {
        lines.push(
          `   - ${app.channel}: start every field with the content block {{content_blocks.\${${plan.appBlock}}}} and follow it with only that field's variable: ${app.fields.map((f) => `${f.label} {{${f.variable}}}`).join(", ")}.`,
        );
      }
    });
  }

  lines.push(
    "",
    "When done:",
    "- Save the Canvas as a draft. Do not launch it, and do not change any message content.",
    `- Reply with the Canvas's exact name and its Canvas id, and list anything you could not do.`,
  );
  return lines.join("\n");
}
