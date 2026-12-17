import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { button } from "@/server/templates/blocks";
import { DEFAULT_EXPORT } from "../scripts/extract-shell";

const exportHtml = fs.readFileSync(DEFAULT_EXPORT, "utf8").replace(/\r\n/g, "\n");

describe("CTA button", () => {
  it("is the export's button with the label and href filled in", () => {
    const real = /<table class="button radius"[\s\S]*?<\/table>\n<!-- cta button end -->/.exec(exportHtml);
    expect(real).not.toBeNull();
    const realButton = real![0].replace("\n<!-- cta button end -->", "");
    const href =
      "https://my.nordaccount.com/plans/?plans_sorting=reverse&highlighted_plan=standard&hide_sidebar=true&force_login=true{{link_currency}}";
    // `&` becomes `&amp;`, which a mail client reads back as the same URL.
    expect(button("Get the Deal", href).replace(/&amp;/g, "&")).toBe(realButton);
  });

  it("escapes copy but leaves Liquid in the href alone", () => {
    const html = button("Save <50%", 'https://x.test/?a="1"{{ link_currency | default: \'usd\' }}');
    expect(html).toContain("Save &lt;50%</a>");
    expect(html).toContain("{{ link_currency | default: 'usd' }}");
    expect(html).toContain("a=&quot;1&quot;");
  });
});
