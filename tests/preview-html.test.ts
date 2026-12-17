import { describe, expect, it } from "vitest";
import { load } from "cheerio";
import { previewHtml } from "@/lib/preview-html";
import { DP_CONDITION } from "@/server/templates/liquid";

const button =
  '<a href="https://my.nordaccount.com/plans/{{link_currency}}" rel="noopener" style="color: #fefefe;" target="_blank">Get the deal</a>';

describe("the Output preview", () => {
  it("keeps the CTA a working link when its href carries a Liquid variable", () => {
    const $ = load(previewHtml(`<p>${button}</p>`, {}));
    const a = $("a");
    expect(a).toHaveLength(1);
    expect(a.attr("href")).toBe("https://my.nordaccount.com/plans/");
    expect(a.attr("target")).toBe("_blank");
    expect(a.text()).toBe("Get the deal");
  });

  it("still shows a price variable in the text as a placeholder", () => {
    const $ = load(previewHtml("<p>From {{price_1m-2y_basic}}/month</p>", {}));
    expect($("p").text()).toBe("From [price_1m-2y_basic]/month");
    expect($("p span")).toHaveLength(1);
  });

  it("shows one side of each DP branch when a version is picked, nested Liquid included", () => {
    const html = [
      "<p>Hi</p>",
      `${DP_CONDITION}<p>Special price{% if x %} soon{% else %} now{% endif %}</p>{% else %}<p>From $3.39</p>{% endif %}`,
      `<a href="#">${DP_CONDITION}Claim{% else %}Get the deal{% endif %}</a>`,
    ].join("");
    const dp = load(previewHtml(html, {}, "dp")).text();
    expect(dp).toMatch(/^HiSpecial price.* soon.* now.*Claim$/);
    expect(dp).not.toMatch(/From \$3\.39|Get the deal|DP users/);
    expect(load(previewHtml(html, {}, "main")).text()).toBe("HiFrom $3.39Get the deal");
    expect(load(previewHtml(html, {})).text()).toContain("DP users");
  });

  it("shows one side of a DP branch on another product's DP attribute", () => {
    const html = `<p>{% if {{custom_attribute.\${pass_user}.DP}} == true %}Claim{% else %}Get the deal{% endif %}</p>`;
    expect(load(previewHtml(html, {}, "dp")).text()).toBe("Claim");
    expect(load(previewHtml(html, {}, "main")).text()).toBe("Get the deal");
    expect(load(previewHtml(html, {})).text()).toContain("DP users");
  });

  it("shows where a content block from the details lands", () => {
    const $ = load(previewHtml('<p class="h4">{{content_blocks.${Offer_ends_in_5_days}}}</p>', {}));
    expect($("p").text()).toBe("Content block: Offer_ends_in_5_days");
  });
});
