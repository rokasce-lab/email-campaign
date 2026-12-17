import type { CheerioAPI, Cheerio } from "cheerio";
import type { AnyNode, Element } from "domhandler";
import type { Badge } from "@/lib/spec/badge";
import type { TemplateKitId, TemplateSlot } from "@/lib/template-kits";
import type { IconSlot, ImageSlot, LinkHrefs, SpacerHeight, SpotSlot } from "../blocks";

export type ShellOptions = {
  title: string;
  preheader: string;
  content: string;
  footerSnippet: string;
  /** The badge strip, which sits above the content; none when absent. */
  badge?: string;
  /**
   * Liquid that must run before any copy, such as the content block that
   * assigns the price variables: the preheader may quote them too.
   */
  bodyTop?: string;
  /** The send's key when translation tags are on: the shell's own image text is tagged too. */
  translateAs?: string | null;
  /** Shell blocks an admin switched off; their lines are left out. */
  omitBlocks?: string[];
};

export type Finding = { rule: string; detail: string; span?: string };

/** The part of the email the layout's blocks fill, where the kit's design rules apply. */
export type ContentRegion = { present: boolean; find: (selector: string) => Cheerio<AnyNode> };

/** What the validator asks of a kit about the rendered bytes. */
export type KitChecks = {
  contentRegion($: CheerioAPI): ContentRegion;
  /** The kit's design rules: its text styles, its spacers, its outer email. */
  design($: CheerioAPI, content: ContentRegion): Finding[];
  buttons($: CheerioAPI): number;
  /** The disclaimer as the email shows it. */
  disclaimer($: CheerioAPI): string;
  /** The content's images by role, and how many icon rows the email has. */
  images($: CheerioAPI, content: ContentRegion): { heroes: Element[]; spots: number; icons: number; iconRows: number };
};

/**
 * One product's email template, as code. The layout file (layouts/email.hbs)
 * owns order and spacing for every kit; a kit owns the markup.
 */
export type TemplateKit = {
  id: TemplateKitId;
  /** Shell content blocks on lines of their own, which Admin → Email output can switch off. */
  shellBlocks: string[];
  /** The button's own colour. The team's colour for an email kind replaces it. */
  buttonColour: string;
  /** How wide the email shows a standard image. */
  heroWidth: number;
  /**
   * The named places the team's rules may set (KIT_INFO), each with the values
   * it takes. A kit declares only what it can honour without changing its
   * markup's structure: no badge without a badge design, a block only if the
   * shell has it on a line of its own.
   */
  slots: readonly TemplateSlot[];
  renderShell(opts: ShellOptions): string;
  header(text: string): string;
  body(text: string, links?: LinkHrefs): string;
  small(text: string): string;
  spacer(h: SpacerHeight): string;
  bullets(items: Array<{ lead: string; text: string }>, links?: LinkHrefs): string;
  image(img: ImageSlot): string;
  button(label: string, href: string, colour?: string): string;
  iconRow(row: { icon: IconSlot | null; lead: string; text: string }, links?: LinkHrefs): string;
  /** Absent: the kit has no spot layout. */
  spotRow?: (spot: SpotSlot, opening: string, links?: LinkHrefs) => string;
  /** Absent: the kit has no badge design, and a picked badge stays out of its emails. */
  badgeStrip?: (badge: Badge, label: string) => string;
  check: KitChecks;
};
