import { describe, expect, it } from "vitest";
import { emailCopy } from "@/lib/schemas/copy";
import { specToBrief } from "@/lib/spec/to-brief";
import { detailsGaps } from "@/lib/spec/rules";
import { assemble, DEFAULT_FOOTER_SNIPPET } from "@/server/templates/assemble";
import { liquidPlanFor } from "@/server/templates/liquid";
import { validateRender } from "@/server/templates/validate";
import type { TemplateKey } from "@/server/templates/registry";
import { fullSpec } from "./spec-fixtures";

/** The email assembled for a campaign with this CTA URL and the link variable, and its validation. */
const emailFor = (ctaUrl: string) => {
  const spec = fullSpec({ ctaUrl });
  spec.details.deal.liquidLink = "link_currency";
  const brief = specToBrief(spec);
  const r = assemble({
    templateKey: brief.templateKey as TemplateKey,
    copy: emailCopy.parse({
      channel: "email",
      subjectOptions: [{ text: "Renew early" }],
      header: { text: "Keep your protection" },
      body: { opening: { text: "Your plan ends soon." } },
      cta: { label: { text: "Get the deal" }, urlRef: "url_primary" },
    }),
    facts: brief.facts,
    disclaimerText: null,
    hero: null,
    footerSnippet: DEFAULT_FOOTER_SNIPPET,
    liquid: { plan: liquidPlanFor(spec), translateAs: null, dp: null },
  });
  const report = validateRender({
    html: r.html,
    plainText: r.plainText,
    templateKey: brief.templateKey as TemplateKey,
    facts: brief.facts,
    subject: r.subject,
    preheader: r.preheader,
    expectedDisclaimer: null,
    campaignSlug: "test",
    imagesArePublic: true,
    footer: DEFAULT_FOOTER_SNIPPET,
    contentBlocks: [],
    badge: null,
  });
  return { href: r.html.match(/<a href="([^"]*)" rel="noopener"/)![1], linkErrors: report.errors.filter((e) => e.rule.startsWith("link_")) };
};
const hrefFor = (ctaUrl: string) => emailFor(ctaUrl).href;

describe("the CTA URL and the Braze link variable", () => {
  it("does not hold the details for a URL without a query string", () => {
    const spec = fullSpec({ ctaUrl: "https://www.nordaccount.com" });
    spec.details.deal.liquidLink = "link_currency";
    expect(detailsGaps(spec, null, "nordvpn").filter((g) => g.path === "details.ctaUrl")).toEqual([]);
  });

  it("starts the query string itself, because Braze sets the variable to &currency=…", () => {
    expect(hrefFor("https://www.nordaccount.com")).toBe("https://www.nordaccount.com?{{link_currency}}");
    expect(hrefFor("https://my.nordaccount.com/plans/")).toBe("https://my.nordaccount.com/plans/?{{link_currency}}");
  });

  it("appends to a query string that is already there, and keeps a #fragment last", () => {
    expect(hrefFor("https://my.nordaccount.com/plans/?force_login=true")).toBe(
      "https://my.nordaccount.com/plans/?force_login=true{{link_currency}}",
    );
    expect(hrefFor("https://my.nordaccount.com/plans/#deal")).toBe("https://my.nordaccount.com/plans/?{{link_currency}}#deal");
  });

  it("passes the link check for every shape it builds", () => {
    for (const url of [
      "https://www.nordaccount.com",
      "https://my.nordaccount.com/plans/?force_login=true",
      "https://my.nordaccount.com/plans/#deal",
      "https://my.nordaccount.com/plans/?a=1#deal",
    ])
      expect(emailFor(url).linkErrors).toEqual([]);
  });

  it("still refuses a link whose address only matches with Liquid taken out of the middle", () => {
    const report = validateRender({
      html: '<a href="https://www.nordaccount{{y}}.com/plans">Go</a>',
      plainText: "",
      templateKey: "standard-no-image",
      facts: { ...specToBrief(fullSpec()).facts, urls: [{ key: "url_primary", url: "https://www.nordaccount.com/plans", label: "CTA" }] },
      subject: "s",
      preheader: "p",
      expectedDisclaimer: null,
      campaignSlug: "test",
      imagesArePublic: true,
      footer: DEFAULT_FOOTER_SNIPPET,
      contentBlocks: [],
      badge: null,
    });
    expect(report.errors.map((e) => e.rule)).toContain("link_not_in_facts");
  });
});
