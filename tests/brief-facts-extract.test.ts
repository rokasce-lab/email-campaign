import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { briefPayload } from "@/lib/schemas/brief";
import { parseBriefDoc, labelBase } from "./brief-doc";
import { proposeFacts } from "@/lib/brief-facts-extract";
import { applyFactCandidate } from "@/lib/brief-builder";

/**
 * The fact chips, run over the retention team's actual words.
 *
 * The header cells of the three Pre-copywriters documents are exactly what a
 * retention manager will paste into "Main topic" and "Other elements". The
 * chips those produce are the chips they will see.
 */
const DIR = join(process.cwd(), "docs/source-extracts/brief-examples");
const withDocs = existsSync(DIR) ? describe : describe.skip;

function headerText(file: string, label: string): string {
  const doc = parseBriefDoc(readFileSync(join(DIR, file), "utf8"));
  const out: string[] = [];
  for (const s of doc.sections)
    for (const b of s.blocks)
      for (const r of b.rows) if (labelBase(r.label) === label) out.push(r.value);
  return out.join("\n");
}

/**
 * What a retention manager would paste: the two header cells, plus the URL
 * row — in the doc the landing page sits in the email table, and in the form
 * it gets pasted into "Other elements" before being ticked as the landing page.
 */
const briefFrom = (file: string) =>
  briefPayload.parse({
    campaignName: "x",
    mainMessage: headerText(file, "Main topic of an email"),
    contextForAi: [headerText(file, "Other elements to mention"), headerText(file, "URL")].join("\n"),
  });

const byKind = (file: string) => {
  const { candidates } = proposeFacts(briefFrom(file));
  return {
    all: candidates,
    of: (kind: string) => candidates.filter((c) => c.kind === kind).map((c) => c.value),
  };
};

withDocs("over the real briefs", () => {
  it("Early Renewal: the plan term is on, the discounts are off, the links are internal", () => {
    const { all, of } = byKind("Pre-copywriters Email & notifications_ 26Q3 August Early Renewal Retention flow.md");
    expect(of("term")).toEqual(["2-year"]);
    expect(all.find((c) => c.kind === "term")!.defaultOn).toBe(true);
    expect(of("percent")).toEqual(["20%", "22%"]);
    expect(all.filter((c) => c.kind === "percent").every((c) => !c.defaultOn)).toBe(true);
    expect(of("coupon")).toEqual([]);
    expect(of("priceMonthly")).toEqual([]); // "$X/month" is a placeholder, not a price
    const urls = all.filter((c) => c.kind === "url");
    expect(urls.length).toBeGreaterThanOrEqual(2);
    expect(urls.every((c) => c.internal)).toBe(true);
  });

  it("HeyPolo: price, total, coupon and the landing page; the partner docs stay internal", () => {
    const { all, of } = byKind("Pre-copywriters Emails & notifications_  26Q3 HeyPolo x-sell campaign.md");
    expect(of("priceMonthly")).toEqual(["$0.99/month"]);
    expect(of("priceTotal")).toEqual(["$11.88/year"]);
    expect(of("coupon")).toEqual(["NORDVIP"]);
    expect(all.find((c) => c.kind === "coupon")!.defaultOn).toBe(true);
    const external = all.filter((c) => c.kind === "url" && !c.internal);
    expect(external.map((c) => c.label)).toContain("heypolo.com");
    // With no landing page yet, the first external link offers to become it.
    const landing = external.find((c) => c.label === "heypolo.com")!;
    expect("url" in landing.target && landing.target.url.key).toBe("url_primary");
    expect(all.filter((c) => c.kind === "url" && c.internal).length).toBeGreaterThanOrEqual(2);
  });

  it("Upgrade: price and total from the topic, the term, the discount off", () => {
    const { all, of } = byKind("Pre-copywriters Email & notifications_ 26Q3 Retention flow _ Upgrade period.md");
    expect(of("priceMonthly")).toEqual(["$4.09/month"]);
    expect(of("priceTotal")).toEqual(["$98.16"]);
    expect(of("term")).toEqual(["2-year"]);
    expect(of("percent")).toEqual(["20%"]);
    expect(all.find((c) => c.kind === "priceMonthly")!.defaultOn).toBe(true);
  });
});

describe("chips and the fact sheet", () => {
  const b = briefPayload.parse({
    campaignName: "x",
    mainMessage: "Get a 2-year plan starting at $4.89/month ($117.36 in total). Use code NORDVIP.",
    facts: { priceMonthly: "$4.89/month" },
  });

  it("marks what is already quotable, and only that", () => {
    const { candidates } = proposeFacts(b);
    const monthly = candidates.find((c) => c.kind === "priceMonthly")!;
    const total = candidates.find((c) => c.kind === "priceTotal")!;
    expect(monthly.quotable).toBe(true);
    expect(total.quotable).toBe(false);
    expect(total.value).toBe("$117.36");
    expect(monthly.defaultOn).toBe(false); // the slot is already filled
  });

  it("applies and takes back exactly what it wrote", () => {
    const { candidates } = proposeFacts(b);
    const term = candidates.find((c) => c.kind === "term")!;
    const on = applyFactCandidate(b, term, true);
    expect(on.facts.extra).toEqual([{ label: "Plan term", value: "2-year" }]);
    expect(proposeFacts(on).candidates.find((c) => c.kind === "term")!.quotable).toBe(true);
    const off = applyFactCandidate(on, term, false);
    expect(off.facts.extra).toEqual([]);

    const total = candidates.find((c) => c.kind === "priceTotal")!;
    expect(applyFactCandidate(b, total, true).facts.priceTotal).toBe("$117.36");
    // A filled slot with a different value is never overwritten.
    const other = { ...b, facts: { ...b.facts, priceTotal: "$99.00" } };
    expect(applyFactCandidate(other, total, true).facts.priceTotal).toBe("$99.00");
  });

  it("ignores the brief's own vocabulary as coupon codes", () => {
    const noisy = briefPayload.parse({
      campaignName: "x",
      contextForAi: "DP & nonDP: prepare the subjects without prices. The CTA and URL go to the WEB app. Coupon code: SAVE20",
    });
    expect(proposeFacts(noisy).candidates.filter((c) => c.kind === "coupon").map((c) => c.value)).toEqual(["SAVE20"]);
  });
});
