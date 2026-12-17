/**
 * Structural keys, derived rather than typed.
 *
 * `content_items` rows are filed under a touchpoint key and an `axis=value`
 * tuple, so every send, axis and axis value needs a stable identifier. The
 * retention manager should never see one: a key is minted from the first
 * non-empty label, never re-derived when the label changes, and shown nowhere.
 * Presets carry fixed keys; only custom axes, added values, sends and links
 * come through here.
 */

const KEY_PATTERN = /^[a-z0-9_]+$/;
const MAX_LEN = 32;

/** "Early renewal #1" → "early_renewal_1". Empty when nothing survives. */
export function slugKey(label: string): string {
  return label
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, MAX_LEN)
    .replace(/_+$/g, "");
}

/** `base`, then `base_2`, `base_3`… — never a key already in `taken`. */
export function uniqueKey(
  base: string,
  taken: Iterable<string>,
  fallback: string,
): string {
  const used = new Set(taken);
  const root = base && KEY_PATTERN.test(base) ? base : fallback;
  if (!used.has(root)) return root;
  for (let n = 2; ; n++) {
    const candidate = `${root.slice(0, MAX_LEN - String(n).length - 1)}_${n}`;
    if (!used.has(candidate)) return candidate;
  }
}

export const deriveSendKey = (name: string, taken: Iterable<string>): string =>
  uniqueKey(slugKey(name), taken, `send_${[...taken].length + 1}`);

export const deriveAxisKey = (label: string, taken: Iterable<string>): string =>
  uniqueKey(slugKey(label), taken, `axis_${[...taken].length + 1}`);

export const deriveValueKey = (label: string, taken: Iterable<string>): string =>
  uniqueKey(slugKey(label), taken, `value_${[...taken].length + 1}`);

/** The landing page is always `url_primary`; every other link is `url_<label>`. */
export const LANDING_PAGE_KEY = "url_primary";

export const deriveUrlKey = (label: string, taken: Iterable<string>): string => {
  const slug = slugKey(label);
  return uniqueKey(slug ? `url_${slug}`.slice(0, MAX_LEN) : "", taken, `url_${[...taken].length + 1}`);
};

export const isValidKey = (key: string): boolean => KEY_PATTERN.test(key);
