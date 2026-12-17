import { createHash } from "node:crypto";
import type { BriefFacts } from "@/lib/schemas/brief";
import type { Badge } from "@/lib/spec/badge";
import { DEFAULT_DP_ATTRIBUTE, layoutRefusal, type TemplateKitId } from "@/lib/template-kits";
import type { EmailCopy } from "@/lib/schemas/copy";
import type { BrazeOutput } from "@/lib/schemas/types";
import { heroDisplaySize } from "@/lib/schemas/asset-specs";
import { resolveUrl } from "@/server/guardrails/urls";
import { parseCopyLinks } from "@/lib/copy-links";
import type * as blocks from "./blocks";
import { kitFor, type TemplateKit } from "./kits";
import {
  branchBlocks,
  branchInline,
  dpCondition,
  toLiquid,
  translated,
  withLinkSuffix,
  type LiquidPlan,
} from "./liquid";
import { BADGE_LOOKS } from "./blocks";
import { loadTemplate, templateFor, type TemplateDefinition } from "./registry";

/**
 * Assembly is a pure function. Same inputs, same bytes — which is what makes
 * the recorded hash meaningful and the golden snapshot tests a real regression
 * suite. No LLM is involved anywhere in this path, by design.
 */
export type AssembleInput = {
  /** A template key as stored: one of the composed keys, or one saved before the two choices. */
  templateKey: string;
  copy: EmailCopy;
  facts: BriefFacts;
  /** Resolved from the disclaimer library by ID — never generated. */
  disclaimerText: string | null;
  hero: blocks.ImageSlot | null;
  /** The spot illustration, for a spot layout. */
  spot?: blocks.ImageSlot | null;
  /**
   * Icon assets for the with-icons layout: icon N goes beside bullet N, and
   * null holds the place of one not approved yet. A bullet with no icon renders
   * as text alone rather than as a broken image, and validation fails it.
   */
  icons?: Array<blocks.ImageSlot | null>;
  /**
   * Braze Liquid, passed through verbatim all the way to the export. It is a
   * value rather than template text, so Handlebars never parses it.
   */
  footerSnippet: string;
  /** Shell content blocks switched off under Admin → Email output. */
  shellBlocksOff?: string[];
  /** The CTA button's colour, from the team's rules for the email's message type. Red when absent. */
  ctaColour?: string;
  /** A badge the app has a design for. A badge described in words never gets here. */
  badge?: Badge;
  /** The product's template kit; NordVPN's when absent. */
  kit?: TemplateKitId;
  /** The custom attribute the DP branch tests; vpn_user when absent. */
  dpAttribute?: string;
  /**
   * Spec campaigns only. Without it the copy is assembled as written, which is
   * what every campaign made before the mind-map form gets.
   */
  liquid?: {
    plan: LiquidPlan;
    /** The send's key, which prefixes every translation tag id; null with the wrapper off. */
    translateAs: string | null;
    /** The DP cell of the same send, branched in on the DP custom attribute. */
    dp: EmailCopy | null;
  };
};

export type AssembleResult = {
  html: string;
  plainText: string;
  hash: string;
  subject: string;
  preheader: string;
  /** Every image the export needs the developer to host. */
  imageManifest: Array<{
    slot: string;
    filename: string;
    width: number;
    height: number;
    url: string;
  }>;
  braze: BrazeOutput | null;
};

export const DEFAULT_FOOTER_SNIPPET =
  "{{content_blocks.${V-footer-billings-note-v2_LOC}}}";

/** The subject the copywriter picked, as written. */
export const chosenSubject = (copy: EmailCopy): string =>
  copy.subjectOptions[copy.subjectChosen]?.text ??
  copy.subjectOptions[0]?.text ??
  "";

/** What a copy slot's text becomes in the email, given the slot's stable id. */
type SlotText = (id: string, text: string) => string;

const asWritten: SlotText = (_id, text) => text;

type Slots = ReturnType<typeof slotsFor>;

function slotsFor(
  kit: TemplateKit,
  copy: EmailCopy,
  def: TemplateDefinition,
  input: AssembleInput,
  ctaUrl: string,
  t: SlotText,
) {
  const bullets = copy.body.bullets.map((b, i) => ({
    lead: t(`bullet_${i + 1}_lead`, b.lead.text),
    text: t(`bullet_${i + 1}_text`, b.text.text),
  }));
  return {
    header: t("header", copy.header.text),
    opening: t("opening", copy.body.opening.text),
    offerDuration: input.liquid?.plan.offerDuration ?? "",
    paragraphs: copy.body.paragraphs.flatMap((p, i) =>
      p.text ? [t(`paragraph_${i + 1}`, p.text)] : [],
    ),
    bullets: def.supportsBullets ? bullets : [],
    bulletList: def.layout.text === "bullets",
    offerLine: t("offer_line", copy.body.offerLine.text),
    closing: t("closing", copy.body.closing.text),
    signature: t("signature", copy.body.signature.text),
    cta: { label: t("cta_label", copy.cta.label.text), url: ctaUrl, colour: input.ctaColour },
    links: new Map(input.facts.urls.map((u) => [u.key, u.url])) as blocks.LinkHrefs,
    disclaimer: input.disclaimerText ?? "",
    // Image text is translated too: Crowdin shows the team's wrapper tagging it.
    hero:
      def.requiresHero && input.hero
        ? { ...input.hero, ...heroDisplaySize(input.hero, kit.heroWidth), alt: t("img_alt_hero", input.hero.alt) }
        : null,
    spot:
      def.requiresSpot && input.spot
        ? {
            ...input.spot,
            alt: t("img_alt_spot", input.spot.alt),
            side: def.layout.image === "spot_left" ? ("left" as const) : ("right" as const),
          }
        : null,
    icons: def.supportsIcons
      ? bullets.map((b, i): { icon: blocks.IconSlot | null; lead: string; text: string } => {
          const asset = (input.icons ?? [])[i];
          return {
            icon: asset && {
              src: asset.src,
              alt: t(`img_alt_icon_${i + 1}`, asset.alt),
              title: t(`img_title_icon_${i + 1}`, asset.alt),
            },
            ...b,
          };
        })
      : [],
  };
}

const renderContent = (kit: TemplateKit, slots: Slots): string =>
  loadTemplate()
    .render({ kit, slots })
    .replace(/\n{3,}/g, "\n\n")
    .trim();

export function assemble(input: AssembleInput): AssembleResult {
  const { copy, facts, liquid } = input;
  const def = templateFor(input.templateKey);
  if (!def) throw new Error(`Unknown template: ${input.templateKey}`);
  const kit = kitFor(input.kit);
  const refusal = layoutRefusal(kit.id, def.layout);
  if (refusal) throw new Error(refusal);

  const resolvedUrl = resolveUrl(copy.cta.urlRef, facts) ?? "";
  const ctaUrl =
    liquid && resolvedUrl ? withLinkSuffix(resolvedUrl, liquid.plan.linkSuffix) : resolvedUrl;

  const send = liquid?.translateAs ?? null;
  const t: SlotText = liquid
    ? (id, text) => {
        const out = toLiquid(text, liquid.plan);
        return send ? translated(`${send}_${id}`, out) : out;
      }
    : asWritten;

  const mainText = new Map<string, string>();
  const slots = slotsFor(kit, copy, def, input, ctaUrl, (id, text) => {
    mainText.set(id, text);
    return t(id, text);
  });
  const subject = t("subject", chosenSubject(copy));
  const preheader = t("preheader", copy.preheader.text);

  // A DP slot that reads the same as the main one keeps its id, so both
  // versions render the same bytes there and the block appears once.
  const dpSlots = liquid?.dp
    ? slotsFor(kit, liquid.dp, def, input, ctaUrl, (id, text) =>
        t(text === mainText.get(id) ? id : `${id}_dp`, text),
      )
    : null;
  const condition = dpCondition(input.dpAttribute ?? DEFAULT_DP_ATTRIBUTE);
  if (dpSlots) {
    // One button whose label branches inside the link, not a button per branch.
    const label = branchInline(slots.cta.label, dpSlots.cta.label, condition);
    slots.cta.label = label;
    dpSlots.cta.label = label;
  }

  const mainContent = renderContent(kit, slots);
  const content = dpSlots
    ? branchBlocks(mainContent, renderContent(kit, dpSlots), condition)
    : mainContent;

  const include = liquid?.plan.include ?? "";
  const badge =
    input.badge && kit.badgeStrip
      ? kit.badgeStrip(input.badge, send ? translated(`${send}_badge`, BADGE_LOOKS[input.badge].label) : BADGE_LOOKS[input.badge].label)
      : "";
  const html = kit.renderShell({
    title: subject,
    preheader,
    content,
    footerSnippet: input.footerSnippet,
    badge,
    bodyTop: include,
    translateAs: send,
    omitBlocks: input.shellBlocksOff,
  });

  const mainPlain = toPlainText({ subject, preheader, slots });
  const plainText = [
    include,
    dpSlots
      ? [
          condition,
          toPlainText({ subject, preheader, slots: dpSlots }),
          "{% else %}",
          mainPlain,
          "{% endif %}",
        ].join("\n")
      : mainPlain,
  ]
    .filter(Boolean)
    .join("\n");

  return {
    html,
    plainText,
    hash: createHash("sha256").update(html).digest("hex"),
    subject,
    preheader,
    // Every image the export must tell the developer to host — icons included,
    // or a with-icons campaign would ship with three broken images.
    imageManifest: [
      ...(slots.hero && input.hero
        ? [
            {
              slot: "hero",
              filename: slots.hero.src.split("/").pop() ?? "hero.png",
              width: input.hero.width,
              height: input.hero.height,
              url: slots.hero.src,
            },
          ]
        : []),
      ...(slots.spot && input.spot
        ? [
            {
              slot: "spot",
              filename: input.spot.src.split("/").pop() ?? "spot.png",
              width: input.spot.width,
              height: input.spot.height,
              url: input.spot.src,
            },
          ]
        : []),
      ...slots.icons.flatMap((row, i) => {
        const asset = (input.icons ?? [])[i];
        return row.icon && asset
          ? [
              {
                slot: `icon-${i + 1}`,
                filename: asset.src.split("/").pop() ?? `icon-${i + 1}.png`,
                width: asset.width,
                height: asset.height,
                url: asset.src,
              },
            ]
          : [];
      }),
    ],
    braze: liquid
      ? {
          subject,
          preheader,
          tokens: [
            ...liquid.plan.prices.map((p) => p.token),
            ...(liquid.plan.linkSuffix ? [liquid.plan.linkSuffix] : []),
          ].filter((token) => html.includes(token)),
          contentBlock: include,
          dpBranch: dpSlots !== null,
          translated: send !== null,
        }
      : null,
  };
}

/**
 * Plain-text alternative. Generated rather than stripped from the HTML so the
 * reading order matches the intended one, and so it never carries markup.
 */
function toPlainText(args: {
  subject: string;
  preheader: string;
  slots: {
    header: string;
    opening: string;
    offerDuration: string;
    paragraphs: string[];
    bullets: Array<{ lead: string; text: string }>;
    offerLine: string;
    closing: string;
    signature: string;
    cta: { label: string; url: string; colour?: string };
    links: blocks.LinkHrefs;
    disclaimer: string;
  };
}): string {
  const s = args.slots;
  const parts = [
    s.header,
    "",
    s.opening,
    ...s.paragraphs.flatMap((p) => ["", p]),
    ...(s.bullets.length
      ? ["", ...s.bullets.map((b) => `- ${b.lead} ${b.text}`.trim())]
      : []),
    ...(s.offerLine ? ["", s.offerLine] : []),
    ...(s.closing ? ["", s.closing] : []),
    ...(s.offerDuration ? ["", s.offerDuration] : []),
    "",
    `${s.cta.label}: ${s.cta.url}`,
    "",
    s.signature,
    ...(s.disclaimer ? ["", s.disclaimer] : []),
  ];
  // A link reads as its words with the address after them.
  const text = parseCopyLinks(parts.join("\n"))
    .map((seg) => {
      if (seg.kind === "text") return seg.text;
      const href = s.links.get(seg.key);
      return href ? `${seg.label} (${href})` : seg.label;
    })
    .join("");
  return text.replace(/\n{3,}/g, "\n\n").trim();
}
