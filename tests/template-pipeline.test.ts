import { describe, expect, it } from "vitest";
import { assemble, DEFAULT_FOOTER_SNIPPET } from "@/server/templates/assemble";
import { validateRender } from "@/server/templates/validate";
import { placeholderImage } from "@/server/templates/placeholder";
import { TEMPLATE_KEYS, TEMPLATES, templateFor } from "@/server/templates/registry";
import { HERO_SIZE } from "@/lib/schemas/asset-specs";
import { describeTemplate } from "@/server/ai/prompt";
import { DEFAULT_LIMITS } from "@/server/guardrails/lint";
import { runGuardrails } from "@/server/guardrails";
import { parseBriefVersion } from "@/lib/spec/gaps";
import { briefPayload } from "@/lib/schemas/brief";
import type { EmailCopy } from "@/lib/schemas/copy";
import { HEYPOLO_DISCLAIMER, heypoloEmail, heypoloFacts } from "./fixtures";

/**
 * The email template the campaign picked is the one truth: what the app asks
 * for, renders and tells the AI never contradicts it.
 */
const image = (width: number, height: number, name = `img-${width}x${height}.png`) => ({
  src: `https://cdn.example.com/${name}`,
  alt: name,
  width,
  height,
  href: null as string | null,
});
const icon = (n: number) => image(64, 64, `icon-${n}.png`);

const build = (templateKey: string, over: { hero?: ReturnType<typeof image>; icons?: Array<ReturnType<typeof image> | null> } = {}) =>
  assemble({
    templateKey,
    copy: heypoloEmail() as EmailCopy,
    facts: heypoloFacts,
    disclaimerText: HEYPOLO_DISCLAIMER,
    hero: over.hero ?? image(1200, 675),
    spot: image(340, 340),
    icons: over.icons ?? [],
    footerSnippet: DEFAULT_FOOTER_SNIPPET,
  });

const check = (templateKey: string, r: ReturnType<typeof build>) =>
  validateRender({
    html: r.html,
    plainText: r.plainText,
    templateKey,
    facts: heypoloFacts,
    subject: r.subject,
    preheader: r.preheader,
    expectedDisclaimer: HEYPOLO_DISCLAIMER,
    campaignSlug: "heypolo-xsell",
    imagesArePublic: true,
    footer: DEFAULT_FOOTER_SNIPPET,
    contentBlocks: [],
    badge: null,
  });

const rules = (report: ReturnType<typeof check>) => report.errors.map((e) => e.rule);

describe("the hero size", () => {
  it("is 1200×675, and the preview's stand-in hero is drawn at it", () => {
    expect(HERO_SIZE).toMatchObject({ width: 1200, height: 675 });
    expect(decodeURIComponent(placeholderImage("hero").src)).toContain('width="1200" height="675"');
  });

  it("refuses the retired 1200×340 hero, naming the size it takes, and passes 1200×675", () => {
    const wrong = check("plain+standard", build("plain+standard", { hero: image(1200, 340) }));
    expect(wrong.ok).toBe(false);
    expect(wrong.errors.find((e) => e.rule === "hero_size")?.detail).toContain("1200×675");
    expect(rules(check("plain+standard", build("plain+standard", { hero: image(1200, 675) })))).not.toContain("hero_size");
  });

  it("offers no smaller-image template, and reads a stored smaller-image key as the standard one", () => {
    expect(TEMPLATE_KEYS.filter((k) => k.includes("smaller"))).toEqual([]);
    expect(templateFor("bullets+smaller")).toBe(TEMPLATES["bullets+standard"]);
    expect(rules(check("plain+smaller", build("plain+smaller", { hero: image(1200, 675) })))).not.toContain("hero_size");
  });
});

describe("an icons template without an icon for every bullet", () => {
  // The fixture has two bullets.
  it("fails validation as a missing slot", () => {
    const report = check("icons+none", build("icons+none", { icons: [icon(1), null] }));
    expect(report.ok).toBe(false);
    expect(report.errors.find((e) => e.rule === "slot_missing")?.detail).toMatch(/icon/i);
    // Bullets are written after Step 2, so the fix is back on the Visuals tab, even at Output.
    expect(report.errors.find((e) => e.rule === "slot_missing")?.detail).toMatch(/Visuals tab.*Prepare visuals.*assemble again/);
    expect(rules(check("icons+none", build("icons+none", { icons: [icon(1)] })))).toContain("slot_missing");
  });

  it("passes with one icon per bullet", () => {
    expect(rules(check("icons+none", build("icons+none", { icons: [icon(1), icon(2)] })))).not.toContain("slot_missing");
  });

  it("keeps each icon beside its own bullet when an earlier one is missing", () => {
    const html = build("icons+none", { icons: [null, icon(2)] }).html;
    const [first, second] = (heypoloEmail() as EmailCopy).body.bullets.map((b) => b.text.text);
    expect(html).toContain("icon-2.png");
    expect(html.indexOf("icon-2.png")).toBeGreaterThan(html.indexOf(first));
    expect(html.indexOf("icon-2.png")).toBeLessThan(html.indexOf(second));
  });
});

describe("what the AI is told about the layout", () => {
  it("places the hero after the header and opening, as the layout does", () => {
    for (const key of ["plain+standard", "bullets+standard"]) {
      const text = describeTemplate(key, DEFAULT_LIMITS);
      expect(text).not.toContain("above the header");
      expect(text).toContain("under the opening");
    }
  });
});

describe("bullets on a template with no bullet list", () => {
  it("blocks, and says they are dropped from the email", () => {
    const findings = runGuardrails(heypoloEmail(), heypoloFacts, { templateSupportsBullets: false });
    const finding = findings.find((f) => f.rule === "bullets_without_slot");
    expect(finding?.level).toBe("fail");
    expect(finding?.detail).toContain("dropped from the email");
    expect(finding?.detail).not.toContain("plain paragraphs");
  });
});

describe("a brief version saved from the mind-map form", () => {
  it("takes its template from the spec, even when the stored key predates the spot layout", () => {
    const stale = briefPayload.parse({ campaignName: "Old spot", templateKey: "plain+standard" });
    const { payload } = parseBriefVersion({
      payload: stale,
      spec: { details: { emailTemplate: { template: { choice: "spot_image", other: "" } } } },
    });
    expect(payload.templateKey).toBe("plain+spot_right");
  });

  it("keeps the stored key while the spec has no template picked, and for a brief with no spec", () => {
    const stored = briefPayload.parse({ campaignName: "x", templateKey: "with-icons" });
    expect(parseBriefVersion({ payload: stored, spec: { details: {} } }).payload.templateKey).toBe("with-icons");
    expect(parseBriefVersion({ payload: stored, spec: null }).payload.templateKey).toBe("with-icons");
  });
});
