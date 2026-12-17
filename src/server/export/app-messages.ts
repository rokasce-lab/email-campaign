import { decodeVariantKey, variantSlug, type AxisLike } from "@/lib/schemas/variant-key";
import { PRICING_AXIS } from "@/server/templates/sends";
import { translated } from "@/server/templates/liquid";

/**
 * The copy of every channel that is not an email, as one sheet. The mind map's
 * output for these is "EN string download with other assets": nothing is
 * assembled into HTML, so the export hands over the approved strings, one row
 * per field, for whoever sets the message up in Braze.
 *
 * With the Step 1 translation wrapper on, each string also comes tagged for
 * Braze's translation feature, in the same id style as the emails.
 */
export type AppMessage = {
  /** The send's key, the one the email of that send uses in its translation ids. */
  touchpointKey: string;
  /** The channel's key: push, modal, slide_up, content_card, ucp_banner. */
  block: string;
  variantKey: string;
  send: string;
  /** The channel as the app names it: PUSH, MODAL, SLIDE-UP, CONTENT CARD, UCP BANNER. */
  channel: string;
  variant: string;
  status: string;
  fields: Array<{ id: string; label: string; text: string }>;
};

const snake = (path: string) =>
  path.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^A-Za-z0-9]+/g, "_").toLowerCase();

/** `cta.label` is `cta_label`; `bullets.0` is `bullet_1`, counted from 1 as the emails' `bullet_1_lead` is. */
const fieldSlug = (path: string) =>
  snake(path.replace(/([A-Za-z]+?)s?\.(\d+)(?=\.|$)/g, (_, name, n) => `${name}_${Number(n) + 1}`));

/**
 * `<send>_<channel>_<field>`, lowercase with underscores, as the emails' ids are.
 * A variant axis with more than one value adds its value, so A and B of one
 * message do not share an id, and the DP version ends in `_dp` as an email's does.
 */
export function translationIdFor(
  axes: AxisLike[],
  touchpointKey: string,
  channelKey: string,
  variantKey: string,
  fieldPath: string,
): string {
  const tuple = decodeVariantKey(variantKey);
  const values = axes
    .filter((a) => a.key !== PRICING_AXIS && a.values.length > 1 && tuple[a.key])
    .map((a) => snake(tuple[a.key]));
  const dp = tuple[PRICING_AXIS] === "dp" ? ["dp"] : [];
  return [snake(touchpointKey), snake(channelKey), fieldSlug(fieldPath), ...values, ...dp].join("_");
}

/** Liquid that picks between texts. Everything else, `{{ }}` included, stays in the text it sits in. */
const BRANCHING = /(\{%-?\s*(?:if|elsif|else|endif|unless|endunless|case|when|endcase)\b[\s\S]*?%\})/;

const hasWords = (s: string) => s.replace(/\{\{[\s\S]*?\}\}/g, "").trim() !== "";

/**
 * A string wrapped for translation. Text with no branches is one tag. Text
 * that branches gets one tag per branch, `<id>_part<n>`, and the `{% if %}`
 * stays outside every tag: Braze reads a tag as one string, so a branch inside
 * it would send both versions to the translators as one. Whitespace stays
 * outside the tag, and a stretch holding only variables is not worth translating.
 */
export function tagText(id: string, text: string): { tagged: string; ids: string[] } {
  const pieces = text.split(BRANCHING);
  if (pieces.length === 1) return { tagged: translated(id, text), ids: text ? [id] : [] };
  const ids: string[] = [];
  const tagged = pieces
    .map((piece, i) => {
      if (i % 2 === 1 || !hasWords(piece)) return piece;
      const partId = `${id}_part${ids.length + 1}`;
      ids.push(partId);
      const [, lead, body, trail] = piece.match(/^(\s*)([\s\S]*?)(\s*)$/)!;
      return `${lead}${translated(partId, body)}${trail}`;
    })
    .join("");
  return { tagged, ids };
}

const cell = (value: string) =>
  /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;

const filled = (m: AppMessage) => m.fields.filter((f) => f.text.trim() !== "");

/**
 * A field left empty is left out: an empty row reads as copy someone forgot.
 * `tagged` adds the translation id and the tagged text to each row.
 */
export function appMessagesCsv(messages: AppMessage[], tagged = false): string {
  const rows = [
    ["send", "channel", "variant", "status", "field", "text", ...(tagged ? ["translation_id", "tagged"] : [])],
    ...messages.flatMap((m) =>
      filled(m).map((f) => {
        const t = tagged ? tagText(f.id, f.text) : null;
        return [m.send, m.channel, m.variant, m.status, f.label, f.text, ...(t ? [t.ids.join(" "), t.tagged] : [])];
      }),
    ),
  ];
  return rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}

/**
 * One paste-ready file per message: each field's label, its translation id and
 * its tagged text. Plain text, because Braze's push, in-app, content card and
 * banner fields take plain text, so HTML would show up literally in the message.
 */
export function pasteReadyFiles(messages: AppMessage[]): Array<{ path: string; content: string }> {
  return messages
    .filter((m) => filled(m).length > 0)
    .map((m) => ({
      path: `app-messages/${[m.touchpointKey, m.block, variantSlug(m.variantKey)].join("-")}.txt`,
      content:
        [
          `${m.send} · ${m.channel}${m.variant ? ` · ${m.variant}` : ""} (${m.status})`,
          "Paste each tagged text into the field named above it.",
          ...filled(m).flatMap((f) => {
            const t = tagText(f.id, f.text);
            return ["", `${f.label} [${t.ids.join(" ")}]`, t.tagged];
          }),
        ].join("\n") + "\n",
    }));
}
