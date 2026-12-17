/**
 * URL allowlist (DESIGN.md §6.4 rule 5).
 *
 * Every URL in customer-facing copy must resolve from the brief's fact sheet.
 * This is not theoretical: the real HeyPolo brief carries four internal Google
 * Docs and Sheets links in "other elements to mention", and any of them
 * reaching a customer would be an incident. Those links live in `contextForAi`
 * and can never become copy URLs, because copy references URLs by key.
 */
import type { BriefFacts } from "@/lib/schemas/brief";
import type { LintFinding } from "@/lib/schemas/copy";
import { LANDING_PAGE_KEY } from "@/lib/brief-keys";
import { linkAllowedIn, parseCopyLinks } from "@/lib/copy-links";

const URL_RE = /https?:\/\/[^\s<>"')\]]+/gi;

/** Hosts that are always wrong in customer copy, whatever the fact sheet says. */
export const NEVER_ALLOWED_HOSTS = [
  "docs.google.com",
  "drive.google.com",
  "sheets.google.com",
  "localhost",
  "127.0.0.1",
  "staging",
  "figma.com",
  "atlassian.net",
  "notion.so",
];

/**
 * A domain written without a scheme, which email apps turn into a link all the
 * same: any two-letter country ending, or a common longer one. Liquid is
 * removed first, and one-letter endings ("e.g.", "a.m.", "U.S.") are not domains.
 */
const BARE_DOMAIN_RE =
  /(?<![@\w.\/-])(?:www\.)?(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:[a-z]{2}|com|net|org|app|info|biz|link|xyz|site|online|shop|store|page|dev|top|club|live|click|vip|pro|win|icu)(?![\w-])(?:\/[^\s<>"')\]]*)?/gi;

const siteOf = (url: string) => parse(url)?.hostname.toLowerCase().replace(/^www\./, "") ?? "";

const LIQUID_RE = /\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}/g;

const parse = (url: string): URL | null => {
  try {
    return new URL(url);
  } catch {
    return null;
  }
};

const trimPath = (path: string) => path.replace(/\/+$/, "");

/** The same scheme and host as a fact-sheet link, and its page or one under it. Query and fragment are free: tracking is added there. */
function allowedBy(url: string, allowed: string[]): boolean {
  const u = parse(url);
  if (!u || u.username || u.password) return false;
  return allowed.some((a) => {
    const ok = parse(a);
    if (!ok || ok.protocol !== u.protocol || ok.host !== u.host) return false;
    const base = trimPath(ok.pathname);
    const path = trimPath(u.pathname);
    return path === base || path.startsWith(`${base}/`);
  });
}

/**
 * A page's whole site ("nordvpn.com", kept as https://nordvpn.com) allows its
 * www. form too, as the bare-domain check above does; an address with a path
 * keeps to its own host. Fact-sheet links keep to theirs as well.
 */
function wholeSiteAllows(site: string, url: string): boolean {
  const ok = parse(site);
  const u = parse(url);
  if (!ok || !u || u.username || u.password) return false;
  return trimPath(ok.pathname) === "" && ok.protocol === u.protocol && ok.port === u.port && siteOf(site) === siteOf(url);
}

function host(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

/**
 * `alsoAllowed` are links a page lets this product's copy carry without the
 * fact sheet, such as its own site; a bare site there allows all of it.
 */
export function checkUrls(
  text: string,
  facts: BriefFacts,
  fieldPath: string,
  alsoAllowed: string[] = [],
): LintFinding[] {
  const findings: LintFinding[] = [];
  const allowed = [...facts.urls.map((u) => u.url), ...alsoAllowed];

  const prose = text.replace(LIQUID_RE, " ");
  const bare = prose
    .replace(URL_RE, " ")
    .match(BARE_DOMAIN_RE)
    ?.map((d) => d.replace(/[.,;:]+$/, ""))
    .filter((d) => !allowed.some((a) => siteOf(a) === siteOf(`https://${d}`)));
  for (const d of bare ?? [])
    findings.push({
      rule: "url_allowlist",
      level: "fail",
      detail: `"${d}" reads as a link, and it is not in the brief fact sheet. Add it there first, then reference it by key.`,
      fieldPath,
      span: d,
    });

  for (const raw of text.match(URL_RE) ?? []) {
    const url = raw.replace(/[.,;:]+$/, "");
    const h = host(url);

    if (NEVER_ALLOWED_HOSTS.some((bad) => h.includes(bad))) {
      findings.push({
        rule: "url_forbidden_host",
        level: "fail",
        detail: `"${h}" is an internal or working host and must never appear in customer copy. Reference the campaign URL from the fact sheet instead.`,
        fieldPath,
        span: url,
      });
      continue;
    }

    if (!allowedBy(url, allowed) && !alsoAllowed.some((site) => wholeSiteAllows(site, url)))
      findings.push({
        rule: "url_allowlist",
        level: "fail",
        detail: `"${url}" is not in the brief fact sheet. Add it there first, then reference it by key.`,
        fieldPath,
        span: url,
      });

    if (url.startsWith("http://"))
      findings.push({
        rule: "url_insecure",
        level: "fail",
        detail: `"${url}" is not HTTPS.`,
        fieldPath,
        span: url,
      });
  }

  return findings;
}

/**
 * `[label](key)` links in copy: only in running text, and only to a link the
 * fact sheet has. A subject or a button cannot hold a link, and a key nobody
 * added in step 1 would ship as plain words.
 */
export function checkCopyLinks(
  text: string,
  facts: BriefFacts,
  fieldPath: string,
): LintFinding[] {
  const known = new Set(facts.urls.map((u) => u.key));
  return parseCopyLinks(text).flatMap((seg): LintFinding[] => {
    if (seg.kind === "text") return [];
    const span = `[${seg.label}](${seg.key})`;
    if (!linkAllowedIn(fieldPath))
      return [{
        rule: "link_not_allowed_here",
        level: "fail",
        detail: `"${seg.label}" is written as a link, and this field cannot hold one. Links go in the body text only: write the words without the (${seg.key}) part.`,
        fieldPath,
        span,
      }];
    if (!known.has(seg.key))
      return [{
        rule: "link_key_unknown",
        level: "fail",
        detail: `"${seg.label}" links to "${seg.key}", which is not a link in this campaign. Add it under Links on Campaign details (step 1), or use one of: ${[...known].join(", ") || "none yet"}.`,
        fieldPath,
        span,
      }];
    return [];
  });
}

/** Validates a `urlRef` on a CTA against the fact sheet's named URLs. */
export function checkUrlRef(
  urlRef: string,
  facts: BriefFacts,
  fieldPath: string,
): LintFinding[] {
  if (facts.urls.some((u) => u.key === urlRef)) return [];
  // The landing page is the CTA URL on Campaign details; any other key is a
  // link someone picked in this item's CTA link field.
  const detail =
    urlRef === LANDING_PAGE_KEY && facts.urls.length === 0
      ?"The button has no link: the CTA URL on Campaign details (step 1) is empty. Fill in CTA URL there and save; this clears on its own."
      : `The button links to "${urlRef}", which is not a link in this campaign's brief. Pick another link in this item's CTA link field${
          facts.urls.length ? ` (${facts.urls.map((u) => u.key).join(", ")})` : ""
        }, or fill in CTA URL on Campaign details (step 1).`;
  return [{ rule: "url_ref_unknown", level: "fail", detail, fieldPath }];
}

/** Resolves a urlRef to its real URL at assembly time. */
export function resolveUrl(urlRef: string, facts: BriefFacts): string | null {
  return facts.urls.find((u) => u.key === urlRef)?.url ?? null;
}
