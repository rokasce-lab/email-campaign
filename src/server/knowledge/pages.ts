import * as cheerio from "cheerio";
import {
  hubAngle,
  hubAudience,
  hubDeal,
  hubType,
  type HubSection,
  type KnowledgeHub,
} from "@/lib/knowledge/hub";
import { OPTION_LABELS } from "@/lib/spec/labels";
import {
  BADGES,
  CHANNEL_LABELS,
  DISCLAIMERS,
  EMAIL_TEMPLATES,
  MESSAGE_TYPES,
  OFFER_DURATIONS,
  SENDERS,
  SPEC_CHANNELS,
} from "@/lib/spec/schema";

/**
 * DEMO. Reads one section of the knowledge hub from a page the team keeps, as
 * Confluence stores it: a table whose first row names the columns, or plain
 * prose for the notes. Anything the page gets wrong is an error that names
 * the page's own words, so whoever edits the page can fix it there; the hub
 * keeps what it had.
 */

export type PageRead<T> = { ok: true; value: T } | { ok: false; error: string };

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

/** The first table of the page, as one record per row, keyed by its column names. */
function tableRows(html: string): Array<Record<string, string>> | null {
  const $ = cheerio.load(html);
  const table = $("table").first();
  if (table.length === 0) return null;
  const rows = table
    .find("tr")
    .toArray()
    .map((tr) =>
      $(tr)
        .children("th,td")
        .toArray()
        .map((cell) => $(cell).text().replace(/\s+/g, " ").trim()),
    );
  const [head, ...body] = rows;
  if (!head) return null;
  return body.filter((r) => r.some(Boolean)).map((r) => Object.fromEntries(head.map((h, i) => [key(h), r[i] ?? ""])));
}

/** The page's prose: headings, paragraphs and list items, one per line. */
export function pageText(html: string): string {
  const $ = cheerio.load(html);
  return $("h1,h2,h3,h4,p,li")
    .toArray()
    // Confluence wraps a list item's words in a paragraph: read it once, as the item.
    .filter((el) => !(el.tagName === "p" && $(el).parents("li").length > 0))
    .map((el) => {
      const text = $(el).text().replace(/\s+/g, " ").trim();
      return el.tagName === "li" ? `- ${text}` : text;
    })
    .filter(Boolean)
    .join("\n");
}

type Column = { field: string; label: string; required?: boolean };

/** Rows of a table as records with the hub's field names. Says which column is missing, in the page's words. */
function records(page: string, html: string, columns: Column[]): PageRead<Array<Record<string, string>>> {
  const rows = tableRows(html);
  if (!rows) return { ok: false, error: `The ${page} page has no table.` };
  if (rows.length === 0) return { ok: false, error: `The ${page} page's table has no rows.` };
  const missing = columns.filter((c) => c.required && !(key(c.label) in rows[0])).map((c) => `"${c.label}"`);
  if (missing.length) return { ok: false, error: `The ${page} page's table has no column ${missing.join(" or ")}.` };
  const out = rows
    .map((row) => Object.fromEntries(columns.map((c) => [c.field, row[key(c.label)] ?? ""])))
    .filter((r) => r.name);
  if (out.length === 0) return { ok: false, error: `No row of the ${page} page has a name.` };
  const twice = out.find((r, i) => out.findIndex((o) => slug(o.name) === slug(r.name)) !== i);
  if (twice) return { ok: false, error: `The ${page} page lists "${twice.name}" twice.` };
  return { ok: true, value: out.map((r) => ({ id: slug(r.name), ...r })) };
}

/** A cell that must be one of the app's options, written as its label. "" stays "". */
function option(page: string, row: string, column: string, value: string, options: readonly string[], labels: (v: string) => string): PageRead<string> {
  if (!value) return { ok: true, value: "" };
  const hit = options.find((o) => key(labels(o)) === key(value) || key(o) === key(value));
  return hit
    ? { ok: true, value: hit }
    : { ok: false, error: `On the ${page} page, "${row}" has ${column} "${value}". It can be: ${options.map(labels).join(", ")}.` };
}
const label = (v: string) => OPTION_LABELS[v as keyof typeof OPTION_LABELS] ?? v;

export const PAGE_COLUMNS = {
  deals: [
    { field: "name", label: "Name", required: true },
    { field: "planName", label: "Plan name", required: true },
    { field: "priceMonthly", label: "Monthly price", required: true },
    { field: "priceTotal", label: "Total price", required: true },
    { field: "percent", label: "Percent" },
    { field: "couponCode", label: "Coupon code" },
    { field: "dpText", label: "DP text" },
    { field: "contentBlockName", label: "Content block", required: true },
    { field: "liquidPriceMonthly", label: "Monthly price variable" },
    { field: "liquidPriceTotal", label: "Total price variable" },
    { field: "liquidLink", label: "CTA link variable" },
  ],
  audiences: [
    { field: "name", label: "Name", required: true },
    { field: "code", label: "Code", required: true },
    { field: "description", label: "Description", required: true },
  ],
  types: [
    { field: "name", label: "Name", required: true },
    { field: "nameWorkflow", label: "Name, first part" },
    { field: "nameTopic", label: "Name, second part" },
    { field: "promotedAction", label: "Promoted action", required: true },
    { field: "audience", label: "Audience", required: true },
    { field: "deal", label: "Deal" },
    { field: "offerDuration", label: "Offer length" },
    { field: "template", label: "Email template", required: true },
    { field: "badge", label: "Badge" },
    { field: "disclaimer", label: "Disclaimer" },
    { field: "messageType", label: "Message type" },
    { field: "sender", label: "Sender" },
    { field: "channels", label: "Channels", required: true },
    { field: "ctaUrl", label: "CTA URL" },
    { field: "imageLocation", label: "Image location" },
    { field: "otherElements", label: "Other elements" },
  ],
  angles: [
    { field: "name", label: "Name", required: true },
    { field: "pitch", label: "Pitch", required: true },
    { field: "topic", label: "Main topic", required: true },
    { field: "elements", label: "Other elements" },
  ],
} satisfies Record<string, Column[]>;

/**
 * One section as its page says it. `hub` is the hub so far, for the names a
 * campaign type points at: a type's audience and deal are written by name on
 * the page and must exist.
 */
export function readSection(section: HubSection, html: string, hub: KnowledgeHub): PageRead<Partial<KnowledgeHub>> {
  if (section === "style" || section === "visuals") {
    const text = pageText(html);
    return text
      ? { ok: true, value: { guidance: { ...hub.guidance, [section]: text } } }
      : { ok: false, error: `The ${section === "style" ? "Style notes" : "Visual notes"} page is empty.` };
  }

  if (section === "blocks") {
    const rows = tableRows(html);
    if (!rows) return { ok: false, error: "The Content blocks page has no table." };
    const find = (pattern: RegExp) => rows.find((r) => pattern.test(Object.values(r)[0] ?? ""));
    const [five, three, footer] = [find(/5/), find(/3/), find(/footer/i)];
    const block = (r: Record<string, string> | undefined) => (r ? (Object.values(r)[1] ?? "").trim() : "");
    // Every email ends with the footer; an offer length may name no block, as none is known yet.
    const absent = [!block(footer) && "Footer"].filter(Boolean);
    if (absent.length) return { ok: false, error: `The Content blocks page names no block for: ${absent.join(", ")}.` };
    return { ok: true, value: { blocks: { five_days: block(five), three_days: block(three), footer: block(footer) } } };
  }

  if (section === "deals") {
    const read = records("Deals", html, PAGE_COLUMNS.deals);
    return read.ok ? { ok: true, value: { deals: read.value.map((r) => hubDeal.parse(r)) } } : read;
  }
  if (section === "audiences") {
    const read = records("Audiences", html, PAGE_COLUMNS.audiences);
    return read.ok ? { ok: true, value: { audiences: read.value.map((r) => hubAudience.parse(r)) } } : read;
  }
  if (section === "angles") {
    const read = records("Angles", html, PAGE_COLUMNS.angles);
    return read.ok ? { ok: true, value: { angles: read.value.map((r) => hubAngle.parse(r)) } } : read;
  }

  const read = records("Campaign types", html, PAGE_COLUMNS.types);
  if (!read.ok) return read;
  const types = [];
  for (const row of read.value) {
    const { audience: audienceName, deal: dealName, channels: channelList, ...rest } = row;
    const audience = hub.audiences.find((a) => key(a.name) === key(audienceName));
    if (!audience)
      return { ok: false, error: `On the Campaign types page, "${row.name}" names the audience "${audienceName}", which is not on the Audiences page.` };
    const deal = dealName ? hub.deals.find((d) => key(d.name) === key(dealName)) : null;
    if (dealName && !deal)
      return { ok: false, error: `On the Campaign types page, "${row.name}" names the deal "${dealName}", which is not on the Deals page.` };
    const picked: Record<string, string> = {};
    for (const [field, column, options] of [
      ["offerDuration", "offer length", OFFER_DURATIONS],
      ["template", "email template", EMAIL_TEMPLATES],
      ["badge", "badge", BADGES],
      ["disclaimer", "disclaimer", DISCLAIMERS],
      ["messageType", "message type", MESSAGE_TYPES],
      ["sender", "sender", SENDERS],
    ] as const) {
      const one = option("Campaign types", row.name, column, rest[field], options, label);
      if (!one.ok) return one;
      picked[field] = one.value;
    }
    const channels: string[] = [];
    for (const name of channelList.split(",").map((c) => c.trim()).filter(Boolean)) {
      const one = option("Campaign types", row.name, "channel", name, SPEC_CHANNELS, (c) => CHANNEL_LABELS[c as keyof typeof CHANNEL_LABELS] ?? c);
      if (!one.ok) return one;
      channels.push(one.value);
    }
    types.push(hubType.parse({ ...rest, ...picked, audienceId: audience.id, dealId: deal?.id ?? "", channels: SPEC_CHANNELS.filter((c) => channels.includes(c)) }));
  }
  return { ok: true, value: { types } };
}
