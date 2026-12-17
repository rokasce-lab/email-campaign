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
  voice: {
    where: "Shown to the copy AI, word for word, for this product's campaigns, in place of the voice charter in Settings.",
    how: "Make a heading named “Voice” (or “Tone of voice”) and write how the copy should sound under it, as sentences or a list. Everything under it, down to the next heading of the same size, is read as written, up to 4,000 characters. Links are not opened, and a table under it is read only as examples.",
    example: [
      "Voice",
      "Start with the most important words. One value per email.",
      "- Say what the reader keeps, not what they lose.",
      "- No exclamation marks in subjects.",
    ],
    reads: { voice: "Start with the most important words. One value per email.\n- Say what the reader keeps, not what they lose.\n- No exclamation marks in subjects." },
    mistakes: [
      { write: "“See the copy guide” with a link", because: "The app never opens links, so the AI is told nothing. Write the guidance on the page." },
      { write: "The voice in bold text instead of a heading", because: "Another bold line ends the section, so only part of it is read. Use a real heading." },
    ],
  },
  visualGuidance: {
    where: "Shown to the image AI, word for word, for this product's campaigns, in place of the visual rules in Settings.",
    how: "Make a heading named “Visual guidance” and write what the visuals should be under it. Everything under it, down to the next heading of the same size, is read as written, up to 4,000 characters. Pictures are not read; describe in words what they show.",
    example: [
      "Visual guidance",
      "The visual shows the email's one benefit, simply and accurately.",
      "- No small details: it must read well on a phone.",
      "- Keep the button's colour out of the visual.",
    ],
    reads: { visualGuidance: "The visual shows the email's one benefit, simply and accurately.\n- No small details: it must read well on a phone.\n- Keep the button's colour out of the visual." },
    mistakes: [
      { write: "Only a screenshot of a good visual", because: "The app can't read pictures. Describe what makes it good in words." },
      { write: "Rules for the email layout, such as spacing or fonts", because: "Those are built into each product's email template; the image AI only makes the picture." },
    ],
  },
  examples: {
    where: "Shown beside the voice or the visual guidance: copy examples to the copy AI, visual examples to the image AI.",
    how: "Make a table whose first row names the columns Topic, Good, Not this and Why; Not this and Why can be left empty. Put it under a heading that says what it is for: a table under “Visual examples” or “Visual guidance” is for visuals, any other is for copy. Describe a visual in words. Every row needs a topic and a good example, or the page can't be saved.",
    example: [
      "Copy examples",
      "Topic | Good | Not this | Why",
      "Subject line | Your VPN ends in 3 days | LAST CHANCE!!! | Say what happens, calmly.",
      "Opening | You've been protected for 2 years. Keep it going. | We noticed you haven't renewed. |",
      "Visual examples",
      "Topic | Good | Not this | Why",
      "Hero | A phone on a café table with a calm shield glowing above it | A hacker in a hoodie | Show the benefit, not the threat.",
    ],
    reads: {
      examples: [
        { kind: "copy", topic: "Subject line", good: "Your VPN ends in 3 days", notThis: "LAST CHANCE!!!", why: "Say what happens, calmly." },
        { kind: "copy", topic: "Opening", good: "You've been protected for 2 years. Keep it going.", notThis: "We noticed you haven't renewed.", why: "" },
        { kind: "visual", topic: "Hero", good: "A phone on a café table with a calm shield glowing above it", notThis: "A hacker in a hoodie", why: "Show the benefit, not the threat." },
      ],
    },
    mistakes: [
      { write: "A row with a topic and no good example", because: "The AI learns most from the good one, so the page can't be saved until each row has it." },
      { write: "Examples in a list instead of a table", because: "The app reads examples only from a table with a Good column." },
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
  bannedPhrases: {
    where: "Looked for in every line of this product's copy, in place of the banned phrases in Settings. A banned phrase holds the campaign until the copy changes or someone overrides it with a reason.",
    how: "Make a table whose first row names a “Banned phrases” column, and write one phrase in each row. Other columns, such as Why, are for people. A product's own list takes the place of the General page's. To remove them all, keep the table with only its heading row. Deleting the whole table instead keeps the ones saved before.",
    example: ["Banned phrases", "Banned phrases | Why", "100% secure | No service can promise it.", "unhackable | Nothing is."],
    reads: { bannedPhrases: ["100% secure", "unhackable"] },
    mistakes: [
      { write: "Banned phrases as a sentence under a heading", because: "The app reads them only from a table column named Banned phrases." },
      { write: "A short word such as “free”", because: "It is found inside other words too, such as “freedom”. Write the whole phrase you mean." },
    ],
  },
  warningPhrases: {
    where: "Looked for in every line of this product's copy, in place of the warning phrases in Settings, and shown as a warning: words that spam filters dislike.",
    how: "Make a table whose first row names a “Warning phrases” column, and write one phrase in each row. A product's own list takes the place of the General page's. To remove them all, keep the table with only its heading row. Deleting the whole table instead keeps the ones saved before.",
    example: ["Warning phrases | Why", "act now | Reads as spam.", "click here | Says nothing about where the link goes."],
    reads: { warningPhrases: ["act now", "click here"] },
    mistakes: [{ write: "The same phrase as a banned and a warning phrase", because: "It is then both blocked and warned about. Keep it in one list." }],
  },
  allowedLinks: {
    where: "Links this product's copy may carry without them being on the campaign's fact sheet, such as the product's own site. Every other link is still checked against the fact sheet.",
    how: "Make a table whose first row names an “Allowed links” column, and write one https address or site in each row. A site such as nordvpn.com allows every page on it, on www.nordvpn.com too; an address allows that page and the pages under it. To remove them all, keep the table with only its heading row. Deleting the whole table instead keeps the ones saved before.",
    example: ["Allowed links | What it is", "nordvpn.com | Our site", "https://support.nordvpn.com/billing | Billing help"],
    reads: { allowedLinks: ["https://nordvpn.com", "https://support.nordvpn.com/billing"] },
    mistakes: [
      { write: "A link starting with http://", because: "Only https links can be allowed." },
      { write: "A Google Doc, Figma or Confluence link", because: "Working links never reach a customer, so the app refuses them." },
    ],
  },
  disclaimerWording: {
    where: "Warns when an email's body carries wording only a disclaimer may, so legal text comes from the disclaimer library. Takes the place of the app's own list of such wording.",
    how: "Make a table whose first row names a “Disclaimer wording” column, and write one phrase in each row, as the disclaimer says it. To remove them all, keep the table with only its heading row. Deleting the whole table instead keeps the ones saved before.",
    example: ["Disclaimer wording | Disclaimer", "automatically renews | Subscription", "prices may appear in a different currency | Currency"],
    reads: { disclaimerWording: ["automatically renews", "prices may appear in a different currency"] },
    mistakes: [{ write: "A whole disclaimer, word for word", because: "A body that says part of it is not caught. Write the phrases that give it away." }],
  },
  checks: {
    where: "Run on this product's copy on every save, each as its own rule with the good example shown beside its finding. A check advises until an admin sets it to Block under Rule states, and can be overridden or skipped on a campaign like any rule.",
    how: "Make a table whose first row names the columns Rule, Check, Field, When, Values, Good, Not this and Why. Check is Must not contain, Must contain, Maximum characters or Maximum words. Field is Subject, Pre-header, Header, Body, Offer line, CTA, Copy on the visual or Any text. When can be empty, or name message types (Transactional, Marketing), channels (Email, Push, In-app, Content card, Banner) or sends (Main, Reminder). Values are the words to look for, separated by semicolons, or one number. The app tests each check on its own Good and Not this and refuses one that gets either wrong. To remove them all, keep the table with only its heading row. Deleting the whole table instead keeps the ones saved before.",
    example: [
      "Checks",
      "Rule | Check | Field | When | Values | Good | Not this | Why",
      "No lifetime promises | Must not contain | Subject | Marketing | lifetime; forever | Your VPN ends in 3 days | Lifetime protection, today only | We can't promise forever.",
      "Offer names the plan | Must contain | Offer line | Email | plan; subscription | Get the 2-year plan for $3.39/month | Only $3.39/month |",
      "Short subject | Maximum characters | Subject | | 50 | Your VPN ends in 3 days | Your NordVPN subscription is about to end, and here is what you lose |",
    ],
    reads: {
      checks: [
        {
          id: "team:no-lifetime-promises",
          name: "No lifetime promises",
          kind: "mustNotContain",
          field: "subject",
          when: { messageTypes: ["marketing"], channels: [], sends: [] },
          values: ["lifetime", "forever"],
          limit: null,
          good: "Your VPN ends in 3 days",
          notThis: "Lifetime protection, today only",
          why: "We can't promise forever.",
        },
        {
          id: "team:offer-names-the-plan",
          name: "Offer names the plan",
          kind: "mustContain",
          field: "offerLine",
          when: { messageTypes: [], channels: ["email"], sends: [] },
          values: ["plan", "subscription"],
          limit: null,
          good: "Get the 2-year plan for $3.39/month",
          notThis: "Only $3.39/month",
          why: "",
        },
        {
          id: "team:short-subject",
          name: "Short subject",
          kind: "maxLength",
          field: "subject",
          when: { messageTypes: [], channels: [], sends: [] },
          values: [],
          limit: 50,
          good: "Your VPN ends in 3 days",
          notThis: "Your NordVPN subscription is about to end, and here is what you lose",
          why: "",
        },
      ],
    },
    mistakes: [
      { write: "A check whose Good example breaks it", because: "The app tests every check on its own examples, and the page can't be saved until they agree." },
      { write: "A rule written as a sentence, such as “keep subjects friendly”", because: "Only the four kinds of check can be run. Put a rule like that in the voice, with an example." },
      { write: "Renaming a check", because: "Its name is how the app knows it, so its state and the overrides given to it start again." },
    ],
  },
  limits: {
    where: "Sets this product's lengths for the guardrails, and the lengths the copy AI writes to, in place of the limits in Settings. A limit left out stays as Settings has it.",
    how: "Make a table whose first row names the columns Limit and Value. Write each limit's name as the app writes it and a whole number beside it. Each limit can be set only inside the range the app allows, which the page check names.",
    example: ["Limits", "Limit | Value", "Subject, maximum characters | 60", "Email body, maximum words | 80"],
    reads: { limits: { subjectMax: 60, bodyWordsMax: 80 } },
    mistakes: [
      { write: "A subject limit of 200", because: "It is outside the range the app allows (30 to 100), so the page can't be saved until it is changed." },
      { write: "“Subject: about 60”", because: "The app reads limits only from a Limit and Value table, as whole numbers." },
    ],
  },
};

/** Topics people keep on these pages that the app does not read from them, with where the app gets them instead. */
export const NOT_READ = [
  {
    id: "copy",
    label: "Copy rules",
    names: /\b(copy|tone|voice)\b/i,
    instead: "Copy guidance is read only under a heading named exactly “Voice”, “Copy voice”, “Voice and tone” or “Tone of voice”. Rename this heading to one of those, or the copy AI does not see what is under it. A table with Topic and Good columns is read as examples under any heading.",
  },
  { id: "claims", label: "Claims", names: /\bclaim|competitor|benefit/i, instead: "Claims written as text are not read. List the phrases copy must never use in a Banned phrases table, or write a check with a good and a not-this example." },
  { id: "notes", label: "Notes and disclaimers", names: /note|disclaimer/i, instead: "A note on the page is not added to emails. Disclaimer texts are kept in Settings; a Disclaimer wording table lists the wording only a disclaimer may carry." },
  { id: "badges", label: "Badges", names: /badge/i, instead: "A product's default badge is set in its Template slots table, from the badges built into its email template. NordPass emails go without one." },
  { id: "app", label: "App messages", names: /app message|in-app|modal|fullscreen|notification|push|content card|banner/i, instead: "App message types are built into the app. Push lengths can be set in a Limits table." },
  {
    id: "visuals",
    label: "Visual rules",
    names: /visual|design|brandbook|technical rules|text or symbols/i,
    instead: "Visual guidance is read only under a heading named exactly “Visual guidance” or “Visual guidelines”. Rename this heading to one of those, or the image AI does not see what is under it. Image sizes are built into the app.",
  },
  { id: "layout", label: "Spacing, colours and logo", names: /spacing|colou?r|logo|font|template/i, instead: "Apart from button colours and the Template slots table (badge, default footer, optional content blocks), these are built into each product's email template." },
] as const;

export type NotReadId = (typeof NOT_READ)[number]["id"];

/** The topic a heading is about: the first that matches, most specific first. */
export const topicOf = (heading: string) => NOT_READ.find((t) => t.names.test(heading)) ?? null;

/**
 * The headings the voice and the visual guidance are read from, word for word.
 * Only these exact names, so a page's other copy or design notes are not sent
 * to the AI by accident.
 */
export const GUIDANCE_HEADINGS = {
  voice: /^(?:(?:copy\s+)?voice(?:\s+(?:and|&)\s+tone)?|tone\s+of\s+voice)$/i,
  visualGuidance: /^visual\s+(?:guidance|guidelines)$/i,
} as const;

/** An examples table under a heading like this is for visuals; any other is for copy. */
export const VISUAL_EXAMPLES = /visual/i;

/** Whether a heading announces something the app does read, so it is not listed as ignored. */
const READ_HEADINGS: Record<RuleSection, RegExp> = {
  naming: /naming/i,
  footerBlocks: /footer/i,
  buttonColours: /^button|^colou?rs?\W*$/i,
  voice: GUIDANCE_HEADINGS.voice,
  visualGuidance: GUIDANCE_HEADINGS.visualGuidance,
  examples: /\bexamples?$/i,
  templateSlots: /\bslots?\b/i,
  bannedPhrases: /^banned\s+(?:phrases|words|claims)$/i,
  warningPhrases: /^(?:warning|spam)\s+(?:phrases|words)$/i,
  allowedLinks: /^allowed\s+(?:links|sites|urls)$/i,
  disclaimerWording: /^disclaimer\s+(?:wording|texts?|phrases)$/i,
  checks: /^(?:(?:team|copy)\s+)?checks$/i,
  limits: /^(?:length\s+)?limits$/i,
};
export const isReadHeading = (heading: string): boolean => RULE_SECTIONS.some((s) => READ_HEADINGS[s].test(heading.trim()));
