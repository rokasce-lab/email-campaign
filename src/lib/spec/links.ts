import { LANDING_PAGE_KEY, slugKey, uniqueKey } from "@/lib/brief-keys";
import { isLinkKey, type LinkKey } from "@/lib/copy-links";
import type { CampaignDetails } from "./schema";

type LinkRow = CampaignDetails["links"][number];

export type SpecLink = { key: LinkKey; label: string; url: string };

export const isHttpsUrl = (value: string): boolean => {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
};

/**
 * Every row's key, from its label: "Terms and Conditions" is
 * `terms_and_conditions_url`. A key is never the landing page's and never
 * repeats, so two rows with one label get `_url` and `_url_2`.
 */
export function linkKeysOf(rows: LinkRow[]): LinkKey[] {
  const taken: string[] = [LANDING_PAGE_KEY];
  return rows.map((row, i) => {
    const slug = slugKey(row.label);
    const base = slug ? `${/^[a-z]/.test(slug) ? "" : "link_"}${slug}_url` : "";
    const key = uniqueKey(base, taken, `link_${i + 1}_url`);
    taken.push(key);
    if (!isLinkKey(key)) throw new Error(`Derived link key "${key}" is not a link key.`);
    return key;
  });
}

/** The rows the copy can link to: a label and an https address. Others are gaps in step 1 (`linkRowGaps`). */
export function specLinksOf(rows: LinkRow[]): SpecLink[] {
  const keys = linkKeysOf(rows);
  return rows.flatMap((row, i) =>
    row.label.trim() && isHttpsUrl(row.url.trim())
      ? [{ key: keys[i]!, label: row.label.trim(), url: row.url.trim() }]
      : [],
  );
}

export function linkRowGaps(rows: LinkRow[]): string[] {
  return rows.flatMap((row, i) => {
    const n = `Link ${i + 1}`;
    if (!row.label.trim() && !row.url.trim()) return [`${n} is empty. Fill it in or remove it.`];
    if (!row.label.trim()) return [`${n} needs the words the copy shows, such as Terms and Conditions.`];
    if (!isHttpsUrl(row.url.trim())) return [`${n} ("${row.label.trim()}") needs a full address starting with https://.`];
    return [];
  });
}
