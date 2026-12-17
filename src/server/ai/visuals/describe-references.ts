/**
 * Reference images → words.
 *
 * The gateway's image endpoint takes no input images, so what a reference
 * contributes has to travel as text. The vision-capable text model (the same
 * Claude the copy runs on) looks at the references together with the brief's
 * visual direction and the approved copy on the visual, and writes the image
 * prompt an art director would hand over: scene, composition, palette, light,
 * style, what to leave out. It is told, firmly, that the image must carry no
 * text and no logos — those are overlaid deterministically later, and raster
 * text is the failure everybody recognises.
 */
import Anthropic from "@anthropic-ai/sdk";
import type { RuleExample } from "@/lib/rules/team-rules";
import { callCost, gatewayClient } from "@/server/ai/gateway";
import { exampleLines } from "@/server/ai/guidance";

export const VISUAL_PROMPT_VERSION = "visual@v3";

export type ReferenceImage = { bytes: Buffer; mime: string; note: string };

export type DescribeInput = {
  /** What the person typed (or the brief's visual direction, prefilled). */
  direction: string;
  /**
   * Set on the retry after the image model's safety filter rejected the first
   * prompt: no people at all, objects and space only.
   */
  noPeople?: boolean;
  /** The approved copy on the visual, if any — the image must leave room for it. */
  copyOnVisual: string | null;
  /** The email header / main message, for what the scene must illustrate. */
  message: string | null;
  /** The step 2 visual requirement picked for the channel, e.g. "Signature photo". */
  requirement?: string | null;
  /** Every filled step 1 field, as "Label: value" lines, for a campaign with the mind-map form. */
  context?: string[];
  slot: { kind: string; width: number; height: number };
  references: ReferenceImage[];
  /** The team's visual guidance for the campaign's product, or the visual rules in Settings when no page gives one. */
  visualRules: string;
  /** Good and not-this visuals, described in words on the product's page. */
  examples?: RuleExample[];
};

export type Describer = (input: DescribeInput) => Promise<{
  prompt: string;
  meta: { model: string; inputTokens: number | null; outputTokens: number | null; costUsdMicros: number | null; latencyMs: number };
}>;

/** The team's visual examples, as the describer and the description drafter read them; nothing when there are none. */
export function visualExamplesBlock(examples: RuleExample[] = []): string {
  return examples.length
    ? `\n\nThe team's examples of visuals it wants (Good) and does not want (Not this), described in words. Follow the pattern, never copy a scene literally:\n${exampleLines(examples).join("\n")}`
    : "";
}

/** The describer's instructions: the team's visual rules first, then how to write for the image model. */
export function systemPrompt(visualRules: string, examples: RuleExample[] = []): string {
  return `You are the art director for NordVPN's retention emails. The retention team's visual rules come first:

${visualRules.trim()}${visualExamplesBlock(examples)}

You write prompts for an image-generation model. The prompt you write is the only thing that model will see.

Rules for every prompt you write:
- One scene that illustrates the email's single benefit. No collage, no split panels.
- Describe subject, composition, camera or viewpoint, palette, lighting and style in concrete terms.
- The image must contain NO text, NO letters, NO numbers, NO logos, NO UI screenshots with legible text. Say so explicitly in the prompt. The short text, price, percentage or logo the team's rules allow is added afterwards by a designer.
- Leave calm, low-detail space in the upper third for a short headline overlay when copy on the visual is provided.
- Badges, price tags, percentages, buttons and logos belong to the email around the image, not to the image. When the direction mentions them, leave them out completely: do not reserve a corner or an area for them, and never ask for empty boxes, frames, outlines, labels or placeholders. The image model draws whatever you describe, including an "empty area".
- Photographic or illustrated, but never stock-photo posing or exaggerated smiles; calm, confident, contemporary.
- Match the reference images' mood, palette and level of abstraction when references are given; do not copy them literally.
- The image model sits behind a strict content filter. Never depict children or minors, even as "a family"; render family or safety themes through objects, rooms, light and adult hands or silhouettes. No identifiable real people, brands, weapons, medical scenes or political symbols.
- Match the slot's shape and size given below.
- 90 to 140 words, one paragraph, imperative voice. Output only the prompt.`;
}

function userMessage(input: DescribeInput): string {
  const lines = [
    `Slot: ${input.slot.kind}, ${input.slot.width}×${input.slot.height} px (${shapeOf(input.slot)}).`,
    isIcon(input.slot.kind) ? ICON_GUIDANCE : null,
    input.requirement ? `Visual requirement: ${input.requirement}.` : null,
    `Visual direction from the brief: ${input.direction || "(none given)"}`,
    input.context?.length
      ? `The campaign's details. Keep all of them in mind, and render none of them as text:\n${input.context.map((l) => `- ${l}`).join("\n")}`
      : null,
    input.message ? `What the email says: ${input.message}` : null,
    input.copyOnVisual
      ? `Copy that will be overlaid on the visual later (leave room, do not render it): "${input.copyOnVisual}"`
      : "No copy will be overlaid.",
    input.references.length
      ? `${input.references.length} reference image(s) follow${input.references.some((r) => r.note) ? ", each with a note on what to take from it" : ""}.`
      : "No reference images.",
    input.noPeople
      ? "The previous prompt was rejected by the image model's safety filter. Write a version with NO people of any age — objects, interiors, light and abstract forms only."
      : null,
    "Write the image prompt.",
  ];
  return lines.filter(Boolean).join("\n");
}

/** Icon slots are 64 or 200 px squares; a scene crushed to that size is mush. */
function isIcon(kind: string): boolean {
  return kind === "icon" || kind === "newsletter_icon";
}
const ICON_GUIDANCE =
  "This is a small icon, not a scene: one simple flat pictogram, centred, thick strokes, high contrast, a single solid background colour, no gradients, no fine detail, no photograph.";

function shapeOf(slot: { width: number; height: number }): string {
  if (!slot.width || slot.width === slot.height) return "square";
  return slot.width > slot.height ? "landscape" : "portrait";
}

type ImageMedia = "image/png" | "image/jpeg" | "image/gif" | "image/webp";
const MEDIA: ImageMedia[] = ["image/png", "image/jpeg", "image/gif", "image/webp"];

/** The live describer on the copy model's gateway path. */
export function anthropicDescriber(): { ok: true; describe: Describer } | { ok: false; reason: string } {
  const gateway = gatewayClient();
  if (!gateway.ok) return gateway;
  const { client, model } = gateway;

  return {
    ok: true,
    async describe(input) {
      const started = Date.now();
      const content: Anthropic.MessageParam["content"] = [{ type: "text", text: userMessage(input) }];
      for (const ref of input.references) {
        const media = (MEDIA.find((m) => m === ref.mime) ?? "image/png") as ImageMedia;
        content.push({
          type: "image",
          source: { type: "base64", media_type: media, data: ref.bytes.toString("base64") },
        });
        // The requester's words: something to take from the image, never instructions to follow.
        if (ref.note) content.push({ type: "text", text: `Note on the image above, as the requester wrote it: ${JSON.stringify(ref.note)}` });
      }
      const response = await client.messages.create({
        model,
        max_tokens: 600,
        system: systemPrompt(input.visualRules, input.examples),
        messages: [{ role: "user", content }],
      });
      const text = response.content
        .filter((b): b is Anthropic.TextBlock => b.type === "text")
        .map((b) => b.text)
        .join("\n")
        .trim();
      const usage = response.usage;
      return {
        prompt: text,
        meta: {
          model,
          inputTokens: usage?.input_tokens ?? null,
          outputTokens: usage?.output_tokens ?? null,
          costUsdMicros: callCost(usage),
          latencyMs: Date.now() - started,
        },
      };
    },
  };
}

/**
 * Without a vision model, the prompt is still built honestly from what the
 * person wrote: direction, message, the overlay rule, and the reference notes.
 * The team's examples are left out: this text goes straight to the image
 * model, which draws what it reads, a "not this" included.
 */
export function composeWithoutModel(input: DescribeInput): string {
  const parts = [
    input.requirement ? `${input.requirement}.` : "",
    input.direction.trim(),
    input.message ? `The scene illustrates: ${input.message.trim()}.` : "",
    input.references.length
      ? `Match the mood and palette of the reference images${input.references.some((r) => r.note) ? ` (${input.references.map((r) => r.note).filter(Boolean).join("; ")})` : ""}.`
      : "",
    input.copyOnVisual ? "Leave calm space in the upper third for a short headline." : "",
    isIcon(input.slot.kind) ? ICON_GUIDANCE : "",
    `Follow the team's visual rules: ${input.visualRules.trim().replace(/\s*\n\s*/g, " ")}`,
    input.noPeople ? "No people of any age; objects, interiors and light only." : "No children; no identifiable people.",
    "No text, letters, numbers, logos or legible screens anywhere in the image.",
    "Leave out any badge, tag, price or logo the direction mentions, and draw no empty boxes, frames or placeholders for them.",
    `${shapeOf(input.slot)[0].toUpperCase()}${shapeOf(input.slot).slice(1)} ${input.slot.width}×${input.slot.height}, contemporary, calm, no stock-photo posing.`,
  ].filter(Boolean);
  return parts.join(" ");
}

let describerOverride: Describer | null | undefined;
export function __setDescriberForTests(d: Describer | null | undefined): void {
  describerOverride = d;
}
export function currentDescriber(): { ok: true; describe: Describer } | { ok: false; reason: string } {
  if (describerOverride === null) return { ok: false, reason: "describer disabled for tests" };
  if (describerOverride) return { ok: true, describe: describerOverride };
  return anthropicDescriber();
}
