import fs from "node:fs";
import path from "node:path";
import { load } from "cheerio";
import { briefFacts } from "@/lib/schemas/brief";
import { emailCopy, type EmailCopy } from "@/lib/schemas/copy";
import type { AssembleInput } from "@/server/templates/assemble";

/**
 * The three NordPass exports in src/server/templates/source/nordpass/, each
 * with its copy in the app's slots, so the NordPass kit can build the same
 * email and be compared with the real one.
 */
const SOURCE = path.join(process.cwd(), "src/server/templates/source/nordpass");
export const exampleHtml = (file: string) => fs.readFileSync(path.join(SOURCE, file), "utf8");

const PLANS = "https://my.nordaccount.com/plans/nordpass/?hide_sidebar=true&force_login=true";
const facts = briefFacts.parse({
  productName: "NordPass",
  urls: [
    { key: "url_primary", url: PLANS, label: "Plans" },
    { key: "url_vault", url: "https://nordpass.com/app/#/vault", label: "Vault" },
    { key: "url_note", url: "https://nordpass.com/app/#/vault?type=note", label: "Secure note" },
    { key: "url_card", url: "https://nordpass.com/app/#/vault?type=credit_card", label: "Credit card" },
    { key: "url_contact", url: "https://nordpass.com/app/#/vault?type=identity", label: "Contact info" },
  ],
});

const f = (text: string) => ({ text });
const copy = (c: {
  header: string;
  opening: string;
  paragraphs?: string[];
  bullets?: Array<[string, string]>;
  offerLine?: string;
  closing?: string;
  cta: string;
  urlRef?: string;
}): EmailCopy =>
  emailCopy.parse({
    channel: "email",
    subjectOptions: [f(c.header)],
    preheader: f(c.opening.slice(0, 80)),
    header: f(c.header),
    body: {
      opening: f(c.opening),
      paragraphs: (c.paragraphs ?? []).map(f),
      bullets: (c.bullets ?? []).map(([lead, text]) => ({ lead: f(lead), text: f(text) })),
      offerLine: f(c.offerLine ?? ""),
      closing: f(c.closing ?? ""),
      signature: f("Stay safe!\nThe NordPass team"),
    },
    cta: { label: f(c.cta), urlRef: c.urlRef ?? "url_primary" },
  });

export type NordPassExample = { name: string; file: string; input: AssembleInput };

const base = { facts, disclaimerText: null, hero: null, kit: "nordpass" as const };

/** Each example's own images, at the sizes the app's slots carry. */
const firstImage = (file: string) => load(exampleHtml(file))("table.row-2 img").first().attr("src")!;
const iconSrcs = (file: string) =>
  load(exampleHtml(file))("table.image_block img")
    .toArray()
    .map((el) => load(el)("img").attr("src")!)
    .filter((src) => !src.includes("6939208e"));

export const NORDPASS_EXAMPLES: NordPassExample[] = [
  {
    name: "image-and-cta",
    file: "nordpass-with-image-and-cta.html",
    input: {
      ...base,
      templateKey: "plain+standard",
      footerSnippet: "{{content_blocks.${p-footer-upsell-dragdrop}}}",
      hero: { src: firstImage("nordpass-with-image-and-cta.html"), alt: "Get a 2-year plan for $0.99/month", width: 1200, height: 675, href: PLANS },
      copy: copy({
        header: "1 day left: Upgrade to Premium for $0.99/month",
        opening: "Upgrade to NordPass Premium and get advanced protection for the passwords you rely on every day.",
        paragraphs: [
          "Put your privacy first with features like Identity Masking, which lets you generate synthetic yet usable personal details you can enter on potentially low-trust services to protect your real identity.",
        ],
        offerLine: "Upgrade to the NordPass Premium 2-year plan for only $0.99/month ($23.76 in total).",
        closing:
          "The offer* is valid until {% assign tomorrow_formatted = 'now' | date: '%s' | plus: 86400 | date: '%B %d, %Y' %}{{tomorrow_formatted}}, 11:59PM UTC.",
        cta: "Upgrade to Premium",
      }),
    },
  },
  {
    name: "bullets",
    file: "nordpass-with-bullets.html",
    input: {
      ...base,
      templateKey: "bullets+none",
      footerSnippet: "{{content_blocks.${p-footer-upsell-dragdrop}}}",
      copy: copy({
        header: "3 days left: Get Premium for $0.99/month",
        opening: "Upgrade to NordPass Premium and gain access to extra features that protect the passwords you rely on every day:",
        bullets: [
          ["Multi-device access.", "Switch between your devices freely without getting automatically logged out."],
          ["Password Health.", "Instantly spot weak and reused passwords you should change."],
          ["Data Breach Scanner.", "Set up dark web scans and get alerted if your personal data is compromised."],
          // The export's fifth point: the app's copy has at most four.
          ["Password sharing.", "Securely share login details with trusted people and manage access permissions."],
        ],
        offerLine: "Get the 2-year NordPass Premium plan for only $0.99/month ($23.76 in total).",
        closing: "The offer* is valid for 3 days.",
        cta: "Upgrade to Premium",
      }),
    },
  },
  {
    name: "feature-images",
    file: "nordpass-with-feature-images.html",
    input: {
      ...base,
      templateKey: "icons+none",
      footerSnippet: "{{content_blocks.${p-footer-general-dragdrop}}}",
      icons: iconSrcs("nordpass-with-feature-images.html").map((src, i) => ({ src, alt: `Icon ${i + 1}`, width: 160, height: 160 })),
      copy: copy({
        header: "Store your sensitive information in a secure place",
        opening:
          "NordPass lets you protect and autofill more than just your passwords — add secure notes, credit card details, contact info, documents, and other valuable information to your vault.",
        bullets: [
          ["", "Store secure notes like your Wi-Fi passwords, alarm system codes, and recovery keys. [Add a secure note](url_note)."],
          ["", "Add credit cards easily with the built-in OCR scanner and autofill the details when you make purchases. [Add a credit card](url_card)."],
          ["", "Save contact info like names, email addresses, phone numbers, and work or home addresses to autofill tedious online forms easily. [Add contact info](url_contact)."],
          ["", "Upload important documents, such as passport and ID copies, driver's licenses, or visas, to your vault in any format. Available only with NordPass Premium."],
        ],
        closing: "Store your most valuable personal information securely with NordPass.",
        cta: "Open NordPass",
        urlRef: "url_vault",
      }),
    },
  },
];

/**
 * The email's blocks in reading order, as the exports and the kit both write
 * them: a heading, a paragraph, a list, an image, a button or a spacer, with
 * its text. The dark band with the logo is left out.
 */
export function blockSequence(html: string): string[] {
  const $ = load(html);
  const blocks = $("h1, table.paragraph_block, table.list_block, table.image_block, table.button_block, div.spacer_block")
    .toArray()
    .filter((el) => $(el).closest("table.row-1").length === 0);
  const text = (el: Parameters<typeof $>[0]) => {
    const lines = $(el).find("p").toArray();
    return (lines.length ? lines.map((p) => $(p).text()).join(" ") : $(el).text()).replace(/\s+/g, " ").trim();
  };
  return blocks.map((el) => {
    const node = $(el);
    if (node.is("h1")) return `heading: ${text(el)}`;
    if (node.is("div.spacer_block")) return `spacer ${/height:(\d+)px/.exec(node.attr("style") ?? "")?.[1]}`;
    if (node.is("table.list_block")) return `list: ${node.find("li").toArray().map(text).join(" | ")}`;
    if (node.is("table.image_block")) return node.closest('td[width^="16.66"], table.icon_row').length ? "icon" : "image";
    if (node.is("table.button_block")) return `button: ${text(el)}`;
    return `paragraph: ${text(el)}`;
  });
}
