import * as cheerio from "cheerio";
import type { TemplateSlotRow } from "@/lib/rules/team-rules";
import { KIT_INFO, TEMPLATE_KITS } from "@/lib/template-kits";

/**
 * The "Template slots" table of a page as Confluence stores it: two columns,
 * Slot and Value, read the same way every time, with no AI in the path. A
 * slot or value is matched to what the templates declare by its words, case
 * and spacing aside; one no template knows keeps the page's words, so the
 * check that refuses it can quote them.
 */

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

const SLOTS = TEMPLATE_KITS.flatMap((k) => KIT_INFO[k].slots);

/** The team pastes a footer as Braze shows it; the slot keeps the block's name. */
const blockName = (s: string) => s.match(/^\{\{\s*content_blocks\.\$\{([^}]+)\}\s*\}\}$/)?.[1]?.trim() ?? s;

const cellText = ($: cheerio.CheerioAPI, cell: Parameters<cheerio.CheerioAPI>[0]) => $(cell).text().replace(/\s+/g, " ").trim();

/** Every slot row on the page, in order; null when the page has no Slot and Value table. */
export function readTemplateSlots(html: string): TemplateSlotRow[] | null {
  const $ = cheerio.load(html);
  const tables = $("table")
    .toArray()
    .map((table) => $(table).find("tr").toArray().map((tr) => $(tr).children("th,td").toArray().map((cell) => cellText($, cell))))
    .filter(([head]) => head?.length === 2 && ["slot", "templateslot"].includes(key(head[0])) && key(head[1]) === "value");
  if (tables.length === 0) return null;
  return tables.flatMap(([, ...rows]) =>
    rows
      .filter((cells) => cells.some(Boolean))
      .map(([cell = "", written = ""]) => {
        // A content block's own slot may be pasted as Braze shows the block too.
        const name = blockName(cell);
        const slot = SLOTS.find((s) => key(s.id) === key(name) || key(s.label) === key(name));
        if (!slot) return { slot: cell, value: written };
        if (slot.values === "contentBlock") return { slot: slot.id, value: blockName(written) };
        return { slot: slot.id, value: slot.values.find((v) => key(v.value) === key(written) || key(v.label) === key(written))?.value ?? written };
      }),
  );
}
