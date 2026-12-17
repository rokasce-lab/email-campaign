import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { briefFacts } from "@/lib/schemas/brief";
import { findUnbalancedTags } from "@/server/templates/tag-balance";
import { validateRender } from "@/server/templates/validate";
import { DEFAULT_FOOTER_SNIPPET } from "@/server/templates/assemble";
import { DEFAULT_EXPORT } from "../scripts/extract-shell";

const exportHtml = fs.readFileSync(DEFAULT_EXPORT, "utf8");

const facts = briefFacts.parse({
  productName: "NordVPN",
  priceMonthly: "",
  priceTotal: "",
  couponCode: "",
  offerWindowDays: [],
  vatNote: "",
  urls: [{ key: "url_primary", url: "https://my.nordaccount.com/plans/", label: "Plans" }],
  disclaimerIds: [],
  extra: [],
});

const validate = (html: string) =>
  validateRender({
    html,
    plainText: "Cancellation deal",
    templateKey: "standard-no-image",
    facts,
    subject: "Made by us, for you",
    preheader: "Two years of essential security",
    expectedDisclaimer: null,
    campaignSlug: "cancellation",
    imagesArePublic: true,
    footer: DEFAULT_FOOTER_SNIPPET,
    contentBlocks: [],
    badge: null,
  });

describe("validateRender on the real production export", () => {
  it("reports only the unclosed <p> in the DP branch as an error", () => {
    const report = validate(exportHtml);
    expect(report.errors.map((e) => e.rule)).toEqual(["html_tag_balance"]);
    expect(report.errors[0].detail).toMatch(/<p> stays open/);
    expect(report.errors[0].detail).toMatch(/line 2[34]\d/);
  });

  it("is clean once the DP branch closes its <p>", () => {
    const fixed = exportHtml
      .replace("<strong>the best price available</strong>!</p>\r\n  {% endif %}", "<strong>the best price available</strong>!\r\n  {% endif %}</p>");
    expect(fixed).not.toBe(exportHtml);
    expect(validate(fixed).errors).toEqual([]);
  });
});

describe("validator scope on the real export", () => {
  const rules = (html: string) => validate(html).errors.map((e) => e.rule);
  const fixedExport = exportHtml.replace(
    "<strong>the best price available</strong>!</p>\r\n  {% endif %}",
    "<strong>the best price available</strong>!\r\n  {% endif %}</p>",
  );

  it("still holds the content region to the approved spacer heights", () => {
    const bad = fixedExport.replace('height="24px"', 'height="25px"');
    expect(rules(bad)).toEqual(["design_system_spacing"]);
  });

  it("still holds the content region's text to the approved styles", () => {
    const bad = fixedExport.replace("font-size: 30px", "font-size: 31px");
    expect(rules(bad)).toEqual(["design_system_text_style"]);
  });

  it("accepts one footer content block and rejects none or two", () => {
    const footer = "{{content_blocks.${V-footer-billings-note-v2_LOC}}}";
    expect(rules(fixedExport.replace(footer, ""))).toEqual(["footer_snippet_missing"]);
    expect(rules(fixedExport.replace(footer, footer + footer))).toEqual([
      "footer_snippet_duplicate",
    ]);
  });

  it("checks the CTA and wrapper by the real structure", () => {
    expect(rules(fixedExport.replace(/table class="button radius"/, 'table class="x"'))).toEqual([
      "cta_missing",
    ]);
    expect(rules(fixedExport.replace('<table class="body"', '<table class="b"')).includes("design_system_wrapper")).toBe(true);
  });
});

describe("tag balance", () => {
  it("treats Liquid as text and accepts balanced branches", () => {
    const html = "<p>{% if a < 3 %}one {{ x }}{% else %}two{% endif %}</p>";
    expect(findUnbalancedTags(html)).toEqual([]);
  });

  it("flags a branch that leaves a tag open", () => {
    const html = "<div><p>{% if a %}one{% else %}two</p>{% endif %}</div>";
    expect(findUnbalancedTags(html)).toHaveLength(1);
  });

  it.each([
    ["an unclosed <td>", "<table><tr><td>x</tr></table>", /<td> is not closed before <\/tr>/],
    ["a stray close", "<div>x</div></div>", /closes a tag that is not open/],
    ["a tag left open at the end", "<div><a href='x'>y</div><p>", /<p> is never closed/],
  ])("flags %s", (_, html, message) => {
    expect(findUnbalancedTags(html).join("\n")).toMatch(message);
  });

  it("ignores void elements, comments and MSO conditionals", () => {
    const html =
      "<!--[if mso]><table><![endif]--><p>a<br>b<img src='x'></p><!-- <div> -->";
    expect(findUnbalancedTags(html)).toEqual([]);
  });
});
