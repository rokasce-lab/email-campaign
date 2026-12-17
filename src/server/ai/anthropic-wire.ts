import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { copyDraftPackage } from "@/lib/schemas/copy-draft";
import { renderExemplarBlock } from "./exemplars";
import type { GenerateRequest } from "./provider";

/**
 * What the Claude driver puts on the wire besides the prompt, and how it reads
 * a text reply. The probe (scripts/ai-probe.ts) imports these so it sends and
 * reads exactly what the driver does.
 */

/** The tool the tool-use modes constrain the answer with. */
export const TOOL_NAME = "emit_copy_package";

/**
 * Input-mode JSON Schema for the tool-use rungs.
 *
 * `io: "input"` matters twice. It keeps `enum`, `const` and `maxItems` as real
 * JSON Schema keywords — the SDK's output-mode transform folds them into
 * `description` prose, where nothing enforces them — and it leaves `.default()`
 * leaves optional instead of demanding the provenance fields
 * (`source`/`status`/`locked`/`lastEditedBy`) that `applyAiProvenance`
 * overwrites server-side anyway.
 */
export const TOOL_INPUT_SCHEMA = z.toJSONSchema(copyDraftPackage, {
  io: "input",
  unrepresentable: "any",
}) as Anthropic.Tool["input_schema"];

/**
 * The one shape models get wrong, stated in prose because the JSON Schema
 * alone does not carry it.
 *
 * Every text leaf is an object — `{"text": "..."}` — and one of those leaves is
 * itself named `text` (`bullets[].text`), so a bare string arrives there
 * instead of an object often enough to be worth pre-empting. Probed against
 * Claude Opus 5 on the Nexos gateway: without this note, forced tool use failed
 * on exactly and only `bullets[].text`.
 */
/**
 * What replaced SHAPE_NOTE.
 *
 * That note existed only to stop models writing `bullets[].text` as a string
 * when the schema wanted an object — a problem created by asking the model to
 * fill provenance-carrying `CopyField`s whose flags were then discarded
 * server-side. The wire format has bare strings, so the confusion is gone and
 * carrying the warning in every request would just cost tokens.
 *
 * What does need saying is the derivation contract, because a field left blank
 * is meaningful rather than missing.
 */
export const SHAPE_NOTE = `Write the email. Leave a notification field blank to inherit the email's wording:
push title <- the chosen subject, push body <- the pre-header, modal title <- the header.
Fill modalBody and slideUpBody always (they are condensations with no source to copy).
Fill pushTitle, pushBody, modalTitle, modalCtaLabel, contentCardTitle or contentCardBody ONLY
when the email field would not work in that place - most often a subject over the push title
limit. Never write the sign-off; it is added for you.`;

export const SCHEMA_SKETCH = {
  cells: [
    {
      touchpointId: "the touchpoint id from the request",
      axisValues: [{ axisId: "vertical", valueId: "a" }],
      angle: "one-line description of this cell's angle",
      email: {
        subjectOptions: ["…", "…"],
        preheader: "…",
        header: "…",
        body: {
          opening: "…",
          paragraphs: ["…"],
          bullets: [{ lead: "…", text: "…" }],
          offerLine: "…",
          closing: "…",
        },
        ctaLabel: "…",
        urlRef: "url_primary",
        disclaimerId: "the id from the request, or null",
        copyOnVisual: "…",
      },
      notifications: {
        modalBody: "the email body condensed to one short paragraph",
        slideUpBody: "the shortest useful form, one or two sentences",
        pushTitle: "",
        pushBody: "",
        modalTitle: "",
        modalCtaLabel: "",
        contentCardTitle: "",
        contentCardBody: "",
      },
      notes: [{ fieldPath: "header", kind: "rationale", text: "why this header" }],
    },
  ],
  rationale: "why these angles",
  changeNotes: [{ touchpointId: "", fieldPath: "", text: "what changed, if a revision" }],
};

/** Whole campaigns in send order, with the shape footer — see ./exemplars.ts. */
export function buildExemplarBlock(request: GenerateRequest): string {
  return renderExemplarBlock(request.exemplars);
}

/** Tolerates a stray code fence or a sentence before the object. */
export function extractJson(text: string): unknown | null {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = (fenced?.[1] ?? text).trim();
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return null;
  }
}
