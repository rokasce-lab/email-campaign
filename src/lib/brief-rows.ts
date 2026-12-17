/**
 * Reading one brief row out of one stored payload.
 *
 * The field registry names where a row lives, but three rows need resolving
 * rather than reading, and each reason is in the source documents:
 *
 *   - **Subject** is whichever of up to three options is currently chosen. The
 *     document shows one subject per cell; the payload holds the shortlist.
 *   - **Email body & CTA** is one cell in the document and six fields in
 *     storage. The decomposition is what the HTML assembly needs; the flattened
 *     form is what a reviewer reads.
 *   - **Disclaimer** and **URL** are IDs and keys, not text.
 *   - **Template** is not in the payload at all. It belongs to the brief's
 *     touchpoint, so it arrives through `context`. Without that the row renders
 *     blank forever while wearing a badge promising a brief-supplied value.
 *
 * Lives here rather than in the workspace component so it can be tested
 * without a DOM — it is where the fidelity of the table view actually rests.
 */
import { BLOCK_ROWS } from "./schemas/field-registry";
import type { RowKey } from "./schemas/field-registry";
import type { BlockKind } from "./schemas/blocks";
import { walkFields, type CopyPayload } from "./schemas/copy";

/** Values for rows the brief owns and the payload does not. */
export type RowContext = { templateName?: string };

export function rowText(
  payload: CopyPayload | null,
  row: RowKey,
  context: RowContext = {},
): string {
  // Only the email block has a Template row. Gated on the channel rather than
  // returning early for every kind, so asking a push item for its template
  // gives "" instead of the email's template name.
  if (row === "template")
    return !payload || payload.channel === "email" ? (context.templateName ?? "") : "";
  if (!payload) return "";
  const fields = walkFields(payload);
  const at = (path: string) =>
    fields.find((f) => f.path === path)?.field.text ?? "";

  if (payload.channel === "email") {
    switch (row) {
      case "subject":
        return at(`subjectOptions.${payload.subjectChosen ?? 0}`);
      case "emailBody":
        return [
          at("body.opening"),
          ...payload.body.paragraphs.map((_, i) => at(`body.paragraphs.${i}`)),
          ...payload.body.bullets.map((_, i) =>
            `${at(`body.bullets.${i}.lead`)} ${at(`body.bullets.${i}.text`)}`.trim(),
          ),
          at("body.offerLine"),
          at("body.closing"),
          // The CTA belongs in this cell: the source row is "Email body & CTA",
          // and the copywriters wrote it inline as "[CTA] Try HeyPolo".
          at("cta.label") ? `[CTA] ${at("cta.label")}` : "",
        ]
          .filter((t) => t.trim())
          .join(" ");
      case "disclaimer":
        return payload.disclaimerId ?? "";
      case "url":
        return payload.cta.urlRef;
      default:
        break;
    }
  }

  const spec = BLOCK_ROWS[payload.channel as BlockKind]?.find(
    (r) => r.key === row,
  );
  if (!spec?.copyPath) return "";

  if (spec.copyPath === "cta.urlRef" && "cta" in payload)
    return "urlRef" in payload.cta ? payload.cta.urlRef : "";
  if (spec.copyPath === "bodyParagraphs" && "bodyParagraphs" in payload)
    return payload.bodyParagraphs
      .map((f) => f.text)
      .filter((t) => t.trim())
      .join(" ");
  return at(spec.copyPath);
}
