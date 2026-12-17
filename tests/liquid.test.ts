import { describe, expect, it } from "vitest";
import { briefFacts } from "@/lib/schemas/brief";
import {
  branchBlocks,
  DP_CONDITION,
  liquidPlanFor,
  toLiquid,
  translated,
} from "@/server/templates/liquid";
import { findLiquidNesting, findUnbalancedTags } from "@/server/templates/tag-balance";
import { validateRender } from "@/server/templates/validate";
import { assemble, DEFAULT_FOOTER_SNIPPET } from "@/server/templates/assemble";
import type { EmailCopy } from "@/lib/schemas/copy";
import { fullSpec } from "./spec-fixtures";
import { heypoloEmail, heypoloFacts } from "./fixtures";

const deal = fullSpec().details.deal;

describe("liquidPlanFor", () => {
  it("maps the deal's amounts and link to the Braze variables it names", () => {
    const plan = liquidPlanFor(
      fullSpec({ deal: { ...deal, priceMonthly: "$3.09/month", contentBlockName: "CurrencyConverter-retention_p12" } }),
    );
    expect(plan.prices).toEqual([
      { literal: "$74.16", token: "{{price_2y_standard}}" },
      { literal: "$3.09", token: "{{price_1m-2y_standard}}" },
    ]);
    expect(plan.linkSuffix).toBe("{{link_currency}}");
    expect(plan.include).toBe("{{content_blocks.${CurrencyConverter-retention_p12}}}");
  });

  it("leaves out a value with no variable name, and the link and include when unset", () => {
    const plan = liquidPlanFor(
      fullSpec({ ctaUrl: "", deal: { ...deal, liquidPriceTotal: "", contentBlockName: "" } }),
    );
    expect(plan.prices.map((p) => p.literal)).toEqual(["$3.09"]);
    expect(plan.linkSuffix).toBe("");
    expect(plan.include).toBe("");
  });
});

describe("one content block named in two Step 1 fields", () => {
  it("goes in the email once, where the deal's variables are set", () => {
    const spec = fullSpec({
      deal: { ...deal, contentBlockName: "Catalog_retention_p24" },
      contentBlock: { offerDuration: " Catalog_retention_p24 ", footer: "Footer_retention_LT" },
    });
    const plan = liquidPlanFor(spec);
    expect(plan.include).toBe("{{content_blocks.${Catalog_retention_p24}}}");
    expect(plan.offerDuration).toBe("");
    const r = assemble({
      templateKey: "standard-no-image",
      copy: heypoloEmail() as EmailCopy,
      facts: heypoloFacts,
      disclaimerText: null,
      hero: null,
      footerSnippet: plan.footer,
      liquid: { plan, translateAs: null, dp: null },
    });
    expect(r.html.split("Catalog_retention_p24").length - 1).toBe(1);
  });
});

describe("toLiquid", () => {
  const plan = liquidPlanFor(fullSpec());

  it("replaces each exact amount with its variable", () => {
    expect(toLiquid("Only $3.09/month ($74.16 in total).", plan)).toBe(
      "Only {{price_1m-2y_standard}}/month ({{price_2y_standard}} in total).",
    );
  });

  it("does not touch a longer number that starts with an amount", () => {
    expect(toLiquid("Was $3.099 and $74.165", plan)).toBe("Was $3.099 and $74.165");
  });
});

describe("branchBlocks", () => {
  const p = (text: string) => `<p class="x">${text}</p>`;
  const lines = (...blocks: string[]) => blocks.join("\n");

  it("keeps shared blocks once and puts whole blocks in each branch", () => {
    const table = "<table>\n<tr><td>CTA</td></tr>\n</table>";
    const main = lines(p("Header"), p("From $3.09"), table, p("Bye"));
    const dp = lines(p("Header"), p("A special deal"), table, p("Bye"));
    const out = branchBlocks(main, dp);

    expect(out).toBe(
      lines(p("Header"), DP_CONDITION, p("A special deal"), "{% else %}", p("From $3.09"), "{% endif %}", table, p("Bye")),
    );
    expect(findUnbalancedTags(out)).toEqual([]);
  });

  it("handles a block only one version has", () => {
    const out = branchBlocks(lines(p("a"), p("b")), lines(p("a")));
    expect(out).toBe(lines(p("a"), DP_CONDITION, "{% else %}", p("b"), "{% endif %}"));
  });

  it("never splits a multi-line block across a branch", () => {
    const list = (item: string) => `<ul>\n<li>${item}</li>\n</ul>`;
    const out = branchBlocks(list("one"), list("two"));
    expect(out).toBe(lines(DP_CONDITION, list("two"), "{% else %}", list("one"), "{% endif %}"));
    expect(findUnbalancedTags(out)).toEqual([]);
  });
});

describe("findLiquidNesting", () => {
  it("accepts translation tags inside each branch", () => {
    const html = `${DP_CONDITION}${translated("main_x_dp", "a")}{% else %}${translated("main_x", "b")}{% endif %}`;
    expect(findLiquidNesting(html)).toEqual([]);
  });

  it("flags control flow inside translated text", () => {
    const html = `{% translation main_x %}${DP_CONDITION}a{% else %}b{% endif %}{% endtranslation %}`;
    expect(findLiquidNesting(html).join("\n")).toMatch(/sits inside the \{% translation %\}/);
    expect(findLiquidNesting("{% if a %}{% translation x %}a{% endif %}{% endtranslation %}")).not.toEqual([]);
  });
});

describe("literal prices", () => {
  const email = () => heypoloEmail() as EmailCopy;
  const facts = briefFacts.parse({ ...heypoloFacts });
  const plan = { prices: [{ literal: "$0.99", token: "{{price_monthly}}" }, { literal: "$11.88", token: "{{price_total}}" }], linkSuffix: "", include: "", offerDuration: "", footer: "" };
  const render = (withLiquid: boolean) => {
    const r = assemble({
      templateKey: "standard-no-image",
      copy: email(),
      facts,
      disclaimerText: null,
      hero: null,
      footerSnippet: DEFAULT_FOOTER_SNIPPET,
      ...(withLiquid ? { liquid: { plan, translateAs: null, dp: null } } : {}),
    });
    return validateRender({
      html: r.html,
      plainText: r.plainText,
      templateKey: "standard-no-image",
      facts,
      subject: "Family safety with more transparency",
      preheader: "The safety app your teenager will actually agree to",
      expectedDisclaimer: null,
      campaignSlug: "heypolo-xsell",
      imagesArePublic: true,
      literalPrices: ["$0.99", "$11.88"],
      footer: DEFAULT_FOOTER_SNIPPET,
      contentBlocks: [],
      badge: null,
    });
  };

  it("blocks an email that quotes a deal price as text", () => {
    const report = render(false);
    expect(report.errors.filter((e) => e.rule === "literal_price").map((e) => e.span)).toEqual([
      "$0.99",
      "$11.88",
    ]);
  });

  it("passes once assembly has swapped the prices for variables", () => {
    expect(render(true).errors.map((e) => e.rule)).not.toContain("literal_price");
  });
});
