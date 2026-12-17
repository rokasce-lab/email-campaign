import { describe, expect, it } from "vitest";
import { emailCopy, type EmailCopy } from "@/lib/schemas/copy";
import type { Badge } from "@/lib/spec/badge";
import { specToBrief } from "@/lib/spec/to-brief";
import { assemble, DEFAULT_FOOTER_SNIPPET } from "@/server/templates/assemble";
import { liquidPlanFor } from "@/server/templates/liquid";
import { SHELL, SHELL_MARKERS } from "@/server/templates/shell";
import { findLiquidNesting, findUnbalancedTags } from "@/server/templates/tag-balance";
import { validateRender } from "@/server/templates/validate";
import { fullSpec } from "./spec-fixtures";

const deal = fullSpec().details.deal;
const spec = fullSpec({
  deal: { ...deal, contentBlockName: "CurrencyConverter-retention_p12", dpText: "the best price available" },
});
const brief = specToBrief(spec);
const plan = liquidPlanFor(spec);

const f = (text: string) => ({ text });
const copy = (body: { offer: string; extra?: string }): EmailCopy =>
  emailCopy.parse({
    channel: "email",
    subjectOptions: [f("Renew early and save"), f("Your early renewal deal")],
    preheader: f("Lock in your plan before it expires"),
    header: f("Made by us, for you"),
    body: {
      opening: f("Dear customer, your subscription expires soon."),
      paragraphs: [f(body.offer), ...(body.extra ? [f(body.extra)] : [])],
      offerLine: f("The offer is valid for 5 days."),
      signature: f("Stay safe!\nThe NordVPN team"),
    },
    cta: { label: f("Get the Deal"), urlRef: "url_primary" },
  });

const main = copy({ offer: "Cover your security for 2 years starting at $3.09/month ($74.16 in total)." });
const dp = copy({
  offer: "Cover your security for 2 years at the best price available!",
  extra: "This price is only for you.",
});

const build = (dpCopy: EmailCopy | null, translateAs: string | null = "main", badge?: Badge) =>
  assemble({
    templateKey: "standard-no-image",
    copy: main,
    facts: brief.facts,
    disclaimerText: null,
    hero: null,
    footerSnippet: plan.footer,
    liquid: { plan, translateAs, dp: dpCopy },
    badge,
  });

const LOGO_TAGGED = 'title="{% translation main_img_title_logo %}NordVPN logo{% endtranslation %}"';

const markers = Object.values(SHELL_MARKERS);
const shellSegments = SHELL.split(new RegExp(`(${markers.join("|")})`)).filter(
  (s) => !markers.includes(s as never),
);

describe("a spec campaign's email, downloaded", () => {
  const r = build(dp);

  it("quotes no literal deal price, only the Braze variables", () => {
    expect(r.html).not.toContain("$3.09");
    expect(r.html).not.toContain("$74.16");
    expect(r.html).toContain("starting at {{price_1m-2y_standard}}/month ({{price_2y_standard}} in total)");
    expect(r.plainText).not.toContain("$3.09");
  });

  it("ends the CTA URL with the link variable, as the export does", () => {
    expect(r.html).toContain('href="https://my.nordaccount.com/plans/?force_login=true{{link_currency}}"');
  });

  it("includes the content block once, at the top of the body", () => {
    const include = "{{content_blocks.${CurrencyConverter-retention_p12}}}";
    expect(r.html.split(include)).toHaveLength(2);
    expect(r.html).toMatch(/<body[^>]*>\{\{content_blocks\.\$\{CurrencyConverter-retention_p12\}\}\}<div style="display: none/);
  });

  it("is the real shell, byte for byte, outside the copy slots and the logo's translated title", () => {
    const html = r.html.replace(LOGO_TAGGED, 'title="NordVPN logo"');
    expect(html.startsWith(shellSegments[0])).toBe(true);
    expect(html.endsWith(shellSegments[shellSegments.length - 1])).toBe(true);
    let at = 0;
    for (const segment of shellSegments) {
      const found = html.indexOf(segment, at);
      expect(found, segment.slice(0, 60)).toBeGreaterThanOrEqual(at);
      at = found + segment.length;
    }
  });

  it("branches main and DP copy on the DP attribute, each branch whole", () => {
    expect(r.html.match(/\{% if \{\{custom_attribute\.\$\{vpn_user\}\.DP\}\} == true %\}/g)).toHaveLength(1);
    expect(r.html.match(/<table class="button radius"/g)).toHaveLength(1);
    expect(r.html.match(/class="h2 fwm"/g)).toHaveLength(1);
    expect(findUnbalancedTags(r.html)).toEqual([]);
    const branch = r.html.slice(r.html.indexOf("{% if {{custom_attribute"), r.html.indexOf("{% endif %}"));
    expect(branch).toContain("main_paragraph_1_dp");
    expect(branch).toContain("main_paragraph_2_dp");
    expect(branch).toContain("main_paragraph_1 %}");
  });

  it("branches on the product's own DP attribute when it has one", () => {
    const pass = assemble({
      templateKey: "standard-no-image",
      copy: main,
      facts: brief.facts,
      disclaimerText: null,
      hero: null,
      footerSnippet: plan.footer,
      liquid: { plan, translateAs: "main", dp },
      dpAttribute: "pass_user",
    });
    const condition = "{% if {{custom_attribute.${pass_user}.DP}} == true %}";
    expect(pass.html.split(condition).length - 1).toBe(1);
    expect(pass.plainText).toContain(condition);
    expect(pass.html + pass.plainText).not.toContain("vpn_user");
    expect(pass.html.replaceAll("pass_user", "vpn_user"), "otherwise the same email").toBe(r.html);
  });

  it("wraps every copy slot in translation tags that never cross a branch", () => {
    expect(findLiquidNesting(r.html)).toEqual([]);
    for (const id of ["header", "opening", "paragraph_1", "offer_line", "signature", "cta_label", "subject", "preheader"])
      expect(r.html, id).toContain(`{% translation main_${id} %}`);
    expect(r.subject).toBe("{% translation main_subject %}Renew early and save{% endtranslation %}");
    expect(r.html).not.toContain("main_closing");
  });

  it("gives the same slot the same id on every assembly", () => {
    const ids = (html: string) => [...html.matchAll(/\{% translation (\w+) %\}/g)].map((m) => m[1]);
    expect(ids(build(dp).html)).toEqual(ids(r.html));
  });

  it("passes the validator with no errors", () => {
    const report = validateRender({
      html: r.html,
      plainText: r.plainText,
      templateKey: "standard-no-image",
      facts: brief.facts,
      subject: "Renew early and save",
      preheader: "Lock in your plan before it expires",
      expectedDisclaimer: null,
      campaignSlug: "renewal",
      imagesArePublic: true,
      literalPrices: ["$3.09", "$74.16"],
      footer: plan.footer,
      contentBlocks: [plan.include, plan.offerDuration],
      badge: null,
    });
    expect(report.errors).toEqual([]);
  });

  it("ends with the footer block from the details, not the configured footer", () => {
    expect(r.html.split("{{content_blocks.${Footer_retention_LT}}}")).toHaveLength(2);
    expect(r.html).not.toContain(DEFAULT_FOOTER_SNIPPET);
    expect(r.html).toMatch(/\{\{content_blocks\.\$\{Footer_retention_LT\}\}\}<\/center>/);
  });

  it("places the offer-duration block once, after the body text and straight before the CTA, even when main and DP branch", () => {
    const block = "{{content_blocks.${Offer_ends_in_5_days}}}";
    expect(r.html.split(block)).toHaveLength(2);
    const at = r.html.indexOf(block);
    expect(r.html.lastIndexOf("{% translation main_offer_line %}", at)).toBeGreaterThan(-1);
    expect(r.html.indexOf('<table class="button radius"', at)).toBeGreaterThan(at);
    expect(r.html.slice(at, r.html.indexOf('<table class="button radius"', at))).not.toContain("translation");
    expect(r.html.indexOf("{% translation main_opening %}")).toBeLessThan(at);
    const text = r.plainText;
    expect(text.indexOf(block)).toBeGreaterThan(text.indexOf("{% translation main_offer_line %}"));
    expect(text.indexOf(block)).toBeLessThan(text.indexOf(r.plainText.match(/\n[^\n]*: https?:[^\n]*/)![0]));
  });

  it("fails validation when a step 1 content block is missing or repeated", () => {
    const report = (html: string) =>
      validateRender({
        html,
        plainText: r.plainText,
        templateKey: "standard-no-image",
        facts: brief.facts,
        subject: "Renew early and save",
        preheader: "Lock in your plan before it expires",
        expectedDisclaimer: null,
        campaignSlug: "renewal",
        imagesArePublic: true,
        footer: plan.footer,
        contentBlocks: [plan.offerDuration],
        badge: null,
      }).errors.map((e) => e.rule);
    expect(report(r.html.replace(plan.offerDuration, ""))).toContain("content_block_count");
    expect(report(r.html.replace(plan.offerDuration, plan.offerDuration + plan.offerDuration))).toContain("content_block_count");
    expect(report(r.html.replace(plan.footer, DEFAULT_FOOTER_SNIPPET))).toContain("footer_snippet_missing");
  });

  it("leaves translation tags out with the wrapper off, and the DP branch out without DP copy", () => {
    const plain = build(null, null);
    expect(plain.html).not.toContain("{% translation");
    expect(plain.html).not.toContain("custom_attribute");
    expect(plain.html).toContain("{{price_2y_standard}}");
    expect(plain.braze).toMatchObject({ dpBranch: false, translated: false });
    expect(plain.html).toContain('title="NordVPN logo"');
  });

  it("tags the badge label on the send's own key, and leaves it plain with the wrapper off", () => {
    const badged = build(dp, "main", "black_friday");
    expect(badged.html).toContain(">{% translation main_badge %}Black Friday{% endtranslation %}</span>");
    expect(findLiquidNesting(badged.html)).toEqual([]);
    expect(build(dp, null, "black_friday").html).toContain(">Black Friday</span>");
    const report = validateRender({
      html: badged.html,
      plainText: badged.plainText,
      templateKey: "standard-no-image",
      facts: brief.facts,
      subject: "Renew early and save",
      preheader: "Lock in your plan before it expires",
      expectedDisclaimer: null,
      campaignSlug: "renewal",
      imagesArePublic: true,
      literalPrices: ["$3.09", "$74.16"],
      footer: plan.footer,
      contentBlocks: [plan.include, plan.offerDuration],
      badge: { kind: "built", badge: "black_friday" },
    });
    expect(report.errors).toEqual([]);
  });

  it("is the real shell with the strip filled in, byte for byte outside it", () => {
    const [before, after] = build(dp, "main", "personal_offer").html.split(/<div style="background-color: #FDF6DE;[\s\S]*?<\/div>\r\n/);
    expect(before + after).toBe(r.html);
  });

  it("translates the image text too: the logo's title and the hero's alt", () => {
    expect(r.html.split(LOGO_TAGGED)).toHaveLength(2);
    const withHero = assemble({
      templateKey: "standard-with-image",
      copy: main,
      facts: brief.facts,
      disclaimerText: null,
      hero: { src: "https://cdn.example.com/hero.png", alt: "A phone with a shield", width: 1200, height: 675 },
      footerSnippet: plan.footer,
      liquid: { plan, translateAs: "main", dp: null },
    });
    expect(withHero.html).toContain(
      'alt="{% translation main_img_alt_hero %}A phone with a shield{% endtranslation %}"',
    );
    const report = validateRender({
      html: withHero.html,
      plainText: withHero.plainText,
      templateKey: "standard-with-image",
      facts: brief.facts,
      subject: "Renew early and save",
      preheader: "Lock in your plan before it expires",
      expectedDisclaimer: null,
      campaignSlug: "renewal",
      imagesArePublic: true,
      literalPrices: ["$3.09", "$74.16"],
      footer: plan.footer,
      contentBlocks: [plan.include, plan.offerDuration],
      badge: null,
    });
    expect(report.errors).toEqual([]);
  });
});
