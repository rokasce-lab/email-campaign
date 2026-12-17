import { describe, expect, it } from "vitest";
import { load } from "cheerio";
import { assemble } from "@/server/templates/assemble";
import { validateRender, type ValidateInput } from "@/server/templates/validate";
import { NORDPASS_MARKERS, NORDPASS_SHELL } from "@/server/templates/kits/nordpass-shell";
import { blockSequence, exampleHtml, NORDPASS_EXAMPLES, type NordPassExample } from "./nordpass-examples";

const byName = (name: string) => NORDPASS_EXAMPLES.find((e) => e.name === name)!;
const built = (ex: NordPassExample, extra: Partial<NordPassExample["input"]> = {}) => assemble({ ...ex.input, ...extra });
const blocksOf = (seq: string[]) => seq.filter((b) => !b.startsWith("spacer"));

const check = (ex: NordPassExample, html: string, extra: Partial<ValidateInput> = {}) =>
  validateRender({
    html,
    plainText: "text",
    templateKey: ex.input.templateKey,
    facts: ex.input.facts,
    subject: "A subject line of a fair length",
    preheader: "A preheader that is long enough to pass the checks",
    expectedDisclaimer: null,
    campaignSlug: "nordpass",
    imagesArePublic: true,
    footer: ex.input.footerSnippet,
    contentBlocks: [],
    badge: null,
    kit: "nordpass",
    ...extra,
  });

describe("the NordPass template builds the team's NordPass emails", () => {
  it.each(NORDPASS_EXAMPLES.map((e) => [e.name, e] as const))("%s: the same blocks, with the same text, as the export", (_name, ex) => {
    const ours = blockSequence(built(ex).html);
    // The bullets export has five points; the app's copy holds four.
    const theirs = blockSequence(exampleHtml(ex.file)).map((b) => (b.startsWith("list: ") ? b.split(" | ").slice(0, 4).join(" | ") : b));
    expect([...blocksOf(ours)].sort()).toEqual([...blocksOf(theirs)].sort());
    expect(ours.filter((b) => b.startsWith("spacer")).every((b) => b === "spacer 24" || b === "spacer 32")).toBe(true);
  });

  it("puts the blocks in the export's order, but for what the shared layout places otherwise", () => {
    const order = (ex: NordPassExample, html: string, leaveOut: (b: string) => boolean) => blocksOf(blockSequence(html)).filter((b) => !leaveOut(b));
    const image = byName("image-and-cta");
    // The layout puts the standard image under the opening; this export has it after the offer.
    expect(order(image, built(image).html, (b) => b === "image")).toEqual(order(image, exampleHtml(image.file), (b) => b === "image"));
    expect(blocksOf(blockSequence(built(image).html))[2]).toBe("image");

    const bullets = byName("bullets");
    // The layout puts the closing line above the button; this export has it below. Its list has a fifth point.
    const closing = (b: string) => b.startsWith("paragraph: The offer*") || b.startsWith("list: ");
    expect(order(bullets, built(bullets).html, closing)).toEqual(order(bullets, exampleHtml(bullets.file), closing));

    const icons = byName("feature-images");
    expect(order(icons, built(icons).html, () => false)).toEqual(order(icons, exampleHtml(icons.file), () => false));
  });

  it("writes every text, list, image and button in the export's own styles", () => {
    for (const ex of NORDPASS_EXAMPLES) {
      const styles = (html: string) => {
        const $ = load(html);
        return new Set(
          $("table.row-2 h1, table.paragraph_block td.pad > div, table.list_block, span.button, span.btn-pad, table.image_block img")
            .toArray()
            .map((el) => $(el).attr("style")),
        );
      };
      const theirs = new Set([...NORDPASS_EXAMPLES].flatMap((e) => [...styles(exampleHtml(e.file))]));
      expect([...styles(built(ex).html)].filter((s) => !theirs.has(s)), ex.name).toEqual([]);
    }
  });

  it("is the export's shell, byte for byte, outside the copy and the phone rules", () => {
    const html = built(byName("bullets")).html;
    const parts = NORDPASS_SHELL.split(new RegExp(Object.values(NORDPASS_MARKERS).join("|")));
    for (const part of parts) expect(html).toContain(part);
    const source = exampleHtml("nordpass-with-image-and-cta.html");
    const phoneRules = /@media \(max-width:645px\)\{[^]*?\}\}/;
    for (const part of parts.flatMap((p) => p.split(phoneRules))) expect(source).toContain(part);
  });

  it("carries nothing of NordVPN's email", () => {
    for (const ex of NORDPASS_EXAMPLES) {
      const { html } = built(ex);
      for (const trace of ["Inter", "NordVPN", "#E02F1F", "Asian_Fonts", "table class=\"container", "th class=\"content"]) expect(html, `${ex.name}: ${trace}`).not.toContain(trace);
    }
  });

  it("passes NordPass's checks, and fails NordVPN's", () => {
    for (const ex of NORDPASS_EXAMPLES) {
      const { html } = built(ex);
      expect(check(ex, html).errors, ex.name).toEqual([]);
      expect(check(ex, html, { kit: "nordvpn" }).errors.map((e) => e.rule), ex.name).toContain("design_system_wrapper");
    }
  });

  it("fails a paragraph or a spacer that is not in NordPass's styles", () => {
    const ex = byName("bullets");
    const { html } = built(ex);
    const rules = (h: string) => check(ex, h).errors.map((e) => e.rule);
    expect(rules(html.replace("font-size:16px;font-weight:400;letter-spacing:0;line-height:1.5", "font-size:15px;font-weight:400;letter-spacing:0;line-height:1.5"))).toContain(
      "design_system_text_style",
    );
    expect(rules(html.replace("height:24px;line-height:24px", "height:18px;line-height:18px"))).toContain("design_system_spacing");
  });

  it("checks the hero and the icons it was given", () => {
    const image = byName("image-and-cta");
    const noHero = built(image, { hero: null }).html;
    expect(check(image, noHero).errors.map((e) => e.rule)).toContain("slot_missing");
    const icons = byName("feature-images");
    const missing = built(icons, { icons: [null, ...icons.input.icons!.slice(1)] }).html;
    expect(check(icons, missing).errors.map((e) => e.rule)).toContain("slot_missing");
  });

  it("gives the button the team's colour for the email kind, keeping its dark bold label", () => {
    const ex = byName("image-and-cta");
    const green = built(ex).html;
    expect(green).toContain("background-color: #00cfb6;");
    const blue = built(ex, { ctaColour: "#3E5FFF" }).html;
    expect(blue).toContain("background-color: #3e5fff;");
    expect(blue).toContain('fillcolor="#3e5fff"');
    expect(blue).not.toContain("#00cfb6");
    const label = load(blue)("span.button").attr("style")!;
    expect(label).toContain("color: #191a1c;");
    expect(label).toContain("font-weight: 700;");
  });

  it("leaves a badge out: NordPass has no badge design yet", () => {
    const ex = byName("bullets");
    const { html } = built(ex, { badge: "personal_offer" });
    expect(html).toBe(built(ex).html);
    const report = check(ex, html, { badge: { kind: "built", badge: "personal_offer" } });
    expect(report.errors).toEqual([]);
    expect(report.warnings.map((w) => w.rule)).toContain("badge_not_built");
  });
});
