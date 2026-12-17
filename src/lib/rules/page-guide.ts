import { RULE_SECTIONS, type RuleSection, type RulesProposal } from "./team-rules";

/**
 * What a knowledge-base page can give the app, told to the people who write
 * the pages. One entry per rule section the app reads, so a section cannot be
 * added without its guide, and an example the app would refuse fails a test.
 */
export type RuleGuide = {
  /** What a campaign does with it. */
  where: string;
  /** How to write it, in one or two sentences. */
  how: string;
  /** Lines that can be copied onto a page. */
  example: string[];
  /** What the app makes of `example`. */
  reads: Partial<RulesProposal>;
  mistakes: { write: string; because: string }[];
};

export const RULE_GUIDES: Record<RuleSection, RuleGuide> = {
  naming: {
    where: "Warns when the campaign name in Step 1, or the name given to a Canvas copy, doesn't follow them.",
    how: "List the parts of a name in order, with the allowed values. Say which parts can be skipped; after the first import, an admin changes that in Settings. Give at least one full example name: the app tests the rules against it and refuses rules that fail it.",
    example: [
      "1. Product name - V/P/L/NA",
      "2. Campaign type or flow name - Billings, Xsell, Retention, etc. (if xsell, add the offered product name)",
      "3. Year and Q - 25Q2, 25Q4 (not necessary for a standard flow)",
      "4. Month in full - June, August, etc.",
      "5. General segment name - EB, Expired, Monthly (if random, skip this step)",
      "6. Deal we're offering - 2y64, 2y0.99, 6m4.69",
      "7. Extra details - Main, Reminder-1, Reminder-2",
      "8. If DP, add DP",
      "Examples: V-Xsell-DedicatedIP-25Q2-June-6m4.69-Reminder-2-DP, P-Retention-24Q4-September-Expired-1y48-Main",
    ],
    reads: {
      naming: {
        parts: [
          { label: "Product name", kind: "oneOf", values: ["V", "P", "L", "NA"], optional: false, scope: "campaign", note: "" },
          { label: "Campaign type or flow name", kind: "words", values: [], optional: false, scope: "campaign", note: "" },
          { label: "Year and Q", kind: "yearQuarter", values: [], optional: true, scope: "campaign", note: "" },
          { label: "Month in full", kind: "month", values: [], optional: false, scope: "campaign", note: "" },
          { label: "General segment name", kind: "word", values: [], optional: true, scope: "campaign", note: "" },
          { label: "Deal we're offering", kind: "deal", values: [], optional: false, scope: "campaign", note: "" },
          { label: "Extra details", kind: "send", values: [], optional: false, scope: "email", note: "" },
          { label: "DP", kind: "literal", values: ["DP"], optional: true, scope: "email", note: "" },
        ],
        examples: ["V-Xsell-DedicatedIP-25Q2-June-6m4.69-Reminder-2-DP", "P-Retention-24Q4-September-Expired-1y48-Main"],
      },
    },
    mistakes: [
      { write: "Rules with no full example name", because: "The app has nothing to test them against, so they can't be saved." },
      { write: "Two parts that can each be several words", because: "The app can't tell where one ends and the next begins. Only one part can be several words." },
    ],
  },
  footerBlocks: {
    where: "Suggested in the Footer field in Step 1.",
    how: "Under a line that says these are footers, write each Braze content block name as text, exactly as it is in Braze. Put a product's footers on that product's own page.",
    example: ["Footer content blocks:", "{{content_blocks.${V-footer-general-without-socials_LOC}}}", "{{content_blocks.${V-footer-transactional_LOC}}}"],
    reads: { footerBlocks: ["V-footer-general-without-socials_LOC", "V-footer-transactional_LOC"] },
    mistakes: [
      { write: "NordVPN footers on the General page", because: "Every product without its own list is then offered them." },
      { write: "“The usual footer”", because: "The app needs the block's exact name." },
    ],
  },
  buttonColours: {
    where: "Colours the button in the email, by message type.",
    how: "Give one colour for transactional emails and one for marketing emails, each as a code with # and six characters.",
    example: ["Button:", "Blue (#3E5FFF) in transactional emails", "Red (#E02F1F) in marketing emails"],
    reads: { buttonColours: { transactional: "#3E5FFF", marketing: "#E02F1F" } },
    mistakes: [
      { write: "“NordVPN blue”", because: "A colour's name has no exact value. Write its code." },
      { write: "A colour for one kind of product update", because: "The app knows only transactional and marketing, so a finer rule is not applied." },
    ],
  },
  templateSlots: {
    where: "Sets the named places in the product's email template: the badge, the default footer, and the content blocks it can leave out. Structure, spacing and fonts stay in the template.",
    how: "Add a table with two columns, Slot and Value, and one row per slot. Write the slot's name and one of the values it takes, as below; a footer is the Braze content block's name. The app reads the table from the Confluence page itself, not from a PDF export.",
    example: [
      "Slot | Value",
      "Badge | Personal offer",
      "Default footer | V-footer-general-without-socials_LOC",
      "V-Asian_Fonts_Pack_LOC | Left out",
    ],
    reads: {
      templateSlots: [
        { slot: "badge", value: "personal_offer" },
        { slot: "footer", value: "V-footer-general-without-socials_LOC" },
        { slot: "block:V-Asian_Fonts_Pack_LOC", value: "left_out" },
      ],
    },
    mistakes: [
      { write: "A badge on the NordPass page", because: "The NordPass template has no badge design, so the page can't be saved with one." },
      { write: "“Logo: the white one”, or a colour", because: "Only the slots the template names can be set. A new layout or logo is built into the template by a developer." },
      { write: "NordVPN's default footer on the General page", because: "Every product without its own then gets it." },
    ],
  },
};

/** Topics people keep on these pages that the app does not read from them, with where the app gets them instead. */
export const NOT_READ = [
  { id: "copy", label: "Copy rules", names: /\b(copy|tone|voice)\b/i, instead: "The copy AI follows the voice charter in Settings." },
  { id: "claims", label: "Claims", names: /\bclaim|competitor|benefit/i, instead: "The app has one list of banned phrases for every product, in Settings under Guardrails." },
  { id: "notes", label: "Notes and disclaimers", names: /note|disclaimer/i, instead: "A note on the page is not added to emails. Disclaimer texts are kept in Settings." },
  { id: "badges", label: "Badges", names: /badge/i, instead: "A product's default badge is set in its Template slots table, from the badges built into its email template. NordPass emails go without one." },
  { id: "app", label: "App messages", names: /app message|in-app|modal|fullscreen|notification|push|content card|banner/i, instead: "App message types and sizes are built into the app." },
  { id: "visuals", label: "Visual rules", names: /visual|design|brandbook|technical rules|text or symbols/i, instead: "The image AI follows the visual rules in Settings. Image sizes are built into the app." },
  { id: "layout", label: "Spacing, colours and logo", names: /spacing|colou?r|logo|font|template/i, instead: "Apart from button colours and the Template slots table (badge, default footer, optional content blocks), these are built into each product's email template." },
] as const;

export type NotReadId = (typeof NOT_READ)[number]["id"];

/** The topic a heading is about: the first that matches, most specific first. */
export const topicOf = (heading: string) => NOT_READ.find((t) => t.names.test(heading)) ?? null;

/** Whether a heading announces something the app does read, so it is not listed as ignored. */
const READ_HEADINGS: Record<RuleSection, RegExp> = { naming: /naming/i, footerBlocks: /footer/i, buttonColours: /^button|^colou?rs?\W*$/i, templateSlots: /\bslots?\b/i };
export const isReadHeading = (heading: string): boolean => RULE_SECTIONS.some((s) => READ_HEADINGS[s].test(heading.trim()));
