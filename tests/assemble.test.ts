import { describe, expect, it } from "vitest";
import { assemble, DEFAULT_FOOTER_SNIPPET } from "@/server/templates/assemble";
import type { Badge, EmailBadge } from "@/lib/spec/badge";
import { BADGE_STRIP_MARK, ICON_ROW, iconRow } from "@/server/templates/blocks";
import { validateRender } from "@/server/templates/validate";
import { TEMPLATE_KEYS } from "@/server/templates/registry";
import type { EmailCopy } from "@/lib/schemas/copy";
import { HEYPOLO_DISCLAIMER, heypoloEmail, heypoloFacts } from "./fixtures";

const email = () => heypoloEmail() as EmailCopy;

const hero = {
  src: "https://cdn.example.com/hero-heypolo-26q3-1200x675.png",
  alt: "A family checking arrival alerts on a phone",
  width: 1200,
  height: 675,
  href: "https://heypolo.com/campaigns/privacy",
};

const spot = {
  src: "https://cdn.example.com/spot-shield-340x340.png",
  alt: "A shield",
  width: 340,
  height: 340,
  href: null as string | null,
};

/** One per bullet in the fixture, for the with-icons layout. */
const icons = [
  {
    src: "https://cdn.example.com/icon-location-64x64.png",
    alt: "Location pin",
    width: 64,
    height: 64,
    href: null as string | null,
  },
  {
    src: "https://cdn.example.com/icon-control-64x64.png",
    alt: "Sliders",
    width: 64,
    height: 64,
    href: null as string | null,
  },
];

/** The four layouts the app had before the two choices; their emails keep their bytes. */
const LEGACY_KEYS = ["standard-with-image", "standard-no-image", "with-bullets", "with-icons"];

const build = (
  templateKey: string = "standard-with-image",
  over: { icons?: typeof icons; copy?: EmailCopy; badge?: Badge; hero?: typeof hero } = {},
) =>
  assemble({
    templateKey,
    copy: over.copy ?? email(),
    facts: heypoloFacts,
    disclaimerText: HEYPOLO_DISCLAIMER,
    hero: over.hero ?? hero,
    spot,
    icons: over.icons ?? icons,
    footerSnippet: DEFAULT_FOOTER_SNIPPET,
    badge: over.badge,
  });

/** The copy-bearing part of the email: the shell's own spacers and logo are not ours. */
const contentOf = (html: string) =>
  html.slice(
    html.indexOf('<p class="h2 fwm"'),
    html.indexOf('</th>\r\n<th class="expander"'),
  );

const check = (r: ReturnType<typeof build>, templateKey: string, badge: EmailBadge | null = null) =>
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
    badge,
  });

describe("assembly is deterministic", () => {
  it("produces identical bytes for identical inputs", () => {
    expect(build().hash).toBe(build().hash);
  });

  it("records a hash over the rendered html", () => {
    const r = build();
    expect(r.hash).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("design system markup", () => {
  it("emits the exact approved text class signatures", () => {
    const { html } = build();
    expect(html).toContain('<p class="h2 fwm"');
    expect(html).toContain('<p class="h4 fwr lead"');
    expect(html).toContain('<p class="small fwr"');
    expect(html).toContain("font-size: 30px; font-weight: 500!important");
    expect(html).toContain("font-size: 16px; font-weight: 400!important");
  });

  it("uses only approved spacer heights", () => {
    const heights = [...contentOf(build().html).matchAll(/<td height="(\d+)"/g)].map((m) =>
      Number(m[1]),
    );
    expect(heights.length).toBeGreaterThan(0);
    expect(heights.every((h) => [10, 24, 32].includes(h))).toBe(true);
  });

  it("puts 32px between header and body, 32px before the CTA", () => {
    const html = build().html;
    const headerIdx = html.indexOf('class="h2 fwm"');
    const after = html.slice(headerIdx, headerIdx + 800);
    expect(after).toContain('height="32"');
  });

  it("keeps the Braze footer snippet literal", () => {
    expect(build().html).toContain(
      "{{content_blocks.${V-footer-billings-note-v2_LOC}}}</center></td>",
    );
  });

  it("wraps bullets in the MSO conditional pair", () => {
    const { html } = build("with-bullets");
    expect(html).toContain("<!--[if gte mso 9]><br /><![endif]-->");
    expect(html).toContain('<ul class="fixed-ul"');
    expect(html).toContain('<div style="display: none;"></div>');
  });

  it("omits the hero for the no-image layout", () => {
    expect(contentOf(build("standard-no-image").html)).not.toContain("<img");
  });
});

describe("the real shell", () => {
  it.each(TEMPLATE_KEYS)("%s assembles inside it with every slot filled", (key) => {
    const r = build(key);
    expect(r.html).toContain("<table class=\"body\"");
    expect(r.html).toContain("NordVPN-logo.png");
    expect(r.html).toContain(`<title>${r.subject}</title>`);
    expect(r.html).toMatch(
      new RegExp(`<body[^>]*><div style="display: none[^>]*>${r.preheader}</div>`),
    );
    expect(r.html).not.toMatch(/@@[A-Z]+@@/);
    expect(r.html).toContain(DEFAULT_FOOTER_SNIPPET);
  });
});

describe("with-icons layout", () => {
  it("renders one row per bullet, each with its icon", () => {
    const { html } = build("with-icons");
    for (const icon of icons) {
      expect(html).toContain(icon.src);
      expect(html).toContain(`alt="${icon.alt}"`);
    }
    // The bullet text survives as body copy rather than as list items. (The
    // `.fixed-ul` rule is in every render's <head>; the markup is what differs.)
    expect(html).toContain("Emergency SOS");
    expect(html).not.toContain('<ul class="fixed-ul"');
  });

  it("lists every icon in the image manifest", () => {
    const r = build("with-icons");
    const slots = r.imageManifest.map((i) => i.slot);
    expect(slots).toEqual(["icon-1", "icon-2"]);
    // A with-icons campaign that shipped without its icons hosted would show
    // three broken images, so the export has to name them.
    expect(r.imageManifest.every((i) => i.width === 64)).toBe(true);
  });

  it("keeps the approved text when an icon is missing", () => {
    const { html } = build("with-icons", { icons: [icons[0]] });
    expect(html).toContain(icons[0].src);
    expect(html).not.toContain(icons[1].src);
    // The second bullet's copy is still there — dropping the row would delete
    // text a human approved.
    expect(html).toContain("Full control.");
  });

  it("passes the design-system validator", () => {
    const report = check(build("with-icons"), "with-icons");
    expect(report.errors).toEqual([]);
  });

  it("gives each icon a title as well as an alt, both tagged for translation", () => {
    const html = assemble({
      templateKey: "with-icons",
      copy: email(),
      facts: heypoloFacts,
      disclaimerText: null,
      hero: null,
      icons,
      footerSnippet: DEFAULT_FOOTER_SNIPPET,
      liquid: { plan: { prices: [], linkSuffix: "", include: "", offerDuration: "", footer: "" }, translateAs: "main", dp: null },
    }).html;
    expect(html).toContain('title="{% translation main_img_title_icon_1 %}Location pin{% endtranslation %}"');
    expect(html).toContain('alt="{% translation main_img_alt_icon_1 %}Location pin{% endtranslation %}"');
  });

  it("drops the lead and its gap when the lead is blank, and keeps the text", () => {
    const row = iconRow({ icon: null, lead: " ", text: "Just the text." });
    expect(row).toContain("Just the text.");
    expect(row).not.toContain("<img");
    expect(row).not.toContain('class="spacer"');
  });

  it("rejects the icon row's text style on a <p> outside the icon column", () => {
    const html = build("standard-no-image").html.replace(
      '<p class="h2 fwm"',
      `<p style="${ICON_ROW.textStyle}">Stray</p>\n<p class="h2 fwm"`,
    );
    const report = check({ ...build("standard-no-image"), html }, "standard-no-image");
    expect(report.errors.map((e) => e.rule)).toEqual(["design_system_text_style"]);
  });

  it("rejects the icon row's styles and 4px gap once the column is not the real column", () => {
    const real = build("with-icons");
    const html = real.html.replaceAll(ICON_ROW.columnStyle, "display: inline-block; width: 70%; vertical-align: top;");
    const report = check({ ...real, html }, "with-icons");
    expect(new Set(report.errors.map((e) => e.rule))).toEqual(
      new Set(["design_system_text_style", "design_system_spacing"]),
    );
  });

  it("rejects a 4px spacer outside the icon column", () => {
    const html = build("standard-no-image").html.replace(
      '<p class="h2 fwm"',
      `${iconRow({ icon: null, lead: "x", text: "y" }).match(/<table class="spacer"[\s\S]*?<\/table>/)![0]}\n<p class="h2 fwm"`,
    );
    const report = check({ ...build("standard-no-image"), html }, "standard-no-image");
    expect(report.errors.map((e) => e.rule)).toEqual(["design_system_spacing"]);
  });
});

describe("badge", () => {
  const stripCount = (html: string) => html.split(BADGE_STRIP_MARK).length - 1;

  it("puts one strip above the content table, in the shell, for a badge with a design", () => {
    const { html } = build("standard-no-image", { badge: "personal_offer" });
    expect(stripCount(html)).toBe(1);
    expect(html.indexOf(BADGE_STRIP_MARK)).toBeLessThan(html.indexOf('<p class="h2 fwm"'));
    expect(html).toMatch(/<\/div>\r\n\t+<table class="row"[^>]*>\r\n\t+<tbody>\r\n\t+<tr[^>]*>\r\n\t+<th class="content/);
    expect(html).toContain(">Personal offer</span>");
  });

  it("puts nothing in the email without a badge", () => {
    expect(stripCount(build("standard-no-image").html)).toBe(0);
  });

  it("passes the validator with a built badge and rejects a missing or a stray strip", () => {
    const badged = build("standard-no-image", { badge: "black_friday" });
    const built: EmailBadge = { kind: "built", badge: "black_friday" };
    expect(check(badged, "standard-no-image", built).errors).toEqual([]);
    expect(check(build("standard-no-image"), "standard-no-image", built).errors.map((e) => e.rule)).toEqual(["badge_count"]);
    expect(check(badged, "standard-no-image", null).errors.map((e) => e.rule)).toEqual(["badge_count"]);
    const twice = { ...badged, html: badged.html.replace('<table class="row"', `${badged.html.match(/<div style="background-color[\s\S]*?<\/div>/)![0]}<table class="row"`) };
    expect(check(twice, "standard-no-image", built).errors.map((e) => e.rule)).toEqual(["badge_count"]);
  });

  it("warns that a badge described in words has no design, and sends the email without one", () => {
    const described: EmailBadge = { kind: "described", text: "A purple Cyber Monday strip" };
    const report = check(build("standard-no-image"), "standard-no-image", described);
    expect(report.errors).toEqual([]);
    expect(report.warnings.find((w) => w.rule === "badge_not_built")?.detail).toContain("A purple Cyber Monday strip");
  });
});

describe("escaping", () => {
  it("escapes copy but leaves Braze Liquid intact", () => {
    const copy = email();
    copy.header.text = `Hi {{ first_name | default: 'there' }} <b>x</b>`;
    const r = assemble({
      templateKey: "standard-no-image",
      copy,
      facts: heypoloFacts,
      disclaimerText: null,
      hero: null,
      footerSnippet: DEFAULT_FOOTER_SNIPPET,
    });
    expect(r.html).toContain("{{ first_name | default: 'there' }}");
    expect(r.html).toContain("&lt;b&gt;x&lt;/b&gt;");
  });

  it("turns signature newlines into <br />", () => {
    expect(build().html).toContain("Stay safe!<br />The NordVPN team");
  });
});

describe("plain text alternative", () => {
  it("is generated, non-empty and carries the CTA url", () => {
    const r = build();
    expect(r.plainText).toContain("Try HeyPolo: https://heypolo.com/campaigns/privacy");
    expect(r.plainText).not.toContain("<");
  });
});

describe("validation gate", () => {
  it("passes a correctly assembled email on every template", () => {
    for (const key of TEMPLATE_KEYS) {
      const report = check(build(key), key);
      expect(report.errors, `${key}: ${JSON.stringify(report.errors)}`).toEqual(
        [],
      );
    }
  });

  it("blocks when the disclaimer has drifted from the library", () => {
    const r = build();
    const report = validateRender({
      html: r.html,
      plainText: r.plainText,
      templateKey: "standard-with-image",
      facts: heypoloFacts,
      subject: r.subject,
      preheader: r.preheader,
      expectedDisclaimer: `${HEYPOLO_DISCLAIMER} Updated.`,
      campaignSlug: "heypolo-xsell",
      imagesArePublic: true,
      footer: DEFAULT_FOOTER_SNIPPET,
      contentBlocks: [],
      badge: null,
    });
    expect(report.errors.map((e) => e.rule)).toContain("disclaimer_drift");
  });

  it("blocks an image with no alt text", () => {
    const r = assemble({
      templateKey: "standard-with-image",
      copy: email(),
      facts: heypoloFacts,
      disclaimerText: HEYPOLO_DISCLAIMER,
      hero: { ...hero, alt: "" },
      footerSnippet: DEFAULT_FOOTER_SNIPPET,
    });
    const report = check(r, "standard-with-image");
    expect(report.errors.map((e) => e.rule)).toContain("image_alt");
  });

  it("blocks a link that is not in the fact sheet", () => {
    const r = assemble({
      templateKey: "standard-with-image",
      copy: email(),
      facts: heypoloFacts,
      disclaimerText: HEYPOLO_DISCLAIMER,
      hero: { ...hero, href: "https://docs.google.com/document/d/1abc/edit" },
      footerSnippet: DEFAULT_FOOTER_SNIPPET,
    });
    const rules = check(r, "standard-with-image").errors.map((e) => e.rule);
    expect(rules).toContain("link_forbidden_host");
  });

  it("blocks a missing footer snippet", () => {
    const r = assemble({
      templateKey: "standard-no-image",
      copy: email(),
      facts: heypoloFacts,
      disclaimerText: null,
      hero: null,
      footerSnippet: "",
    });
    const rules = check(r, "standard-no-image").errors.map((e) => e.rule);
    expect(rules).toContain("footer_snippet_missing");
  });

  it("warns while images have no public host", () => {
    const r = build();
    const report = validateRender({
      html: r.html,
      plainText: r.plainText,
      templateKey: "standard-with-image",
      facts: heypoloFacts,
      subject: r.subject,
      preheader: r.preheader,
      expectedDisclaimer: HEYPOLO_DISCLAIMER,
      campaignSlug: "heypolo-xsell",
      imagesArePublic: false,
      footer: DEFAULT_FOOTER_SNIPPET,
      contentBlocks: [],
      badge: null,
    });
    expect(report.warnings.map((w) => w.rule)).toContain(
      "image_hosting_pending",
    );
  });

  it("reports the Braze snippet check as unverified rather than passing", () => {
    const report = check(build(), "standard-with-image");
    expect(report.warnings.map((w) => w.rule)).toContain(
      "snippet_existence_unverified",
    );
  });
});

describe("the hero as the team's sent emails show it", () => {
  const heroTag = (file: { width: number; height: number }) => {
    const r = assemble({ templateKey: "standard-with-image", copy: email(), facts: heypoloFacts, disclaimerText: HEYPOLO_DISCLAIMER, hero: { ...hero, ...file }, footerSnippet: DEFAULT_FOOTER_SNIPPET });
    return { tag: r.html.match(/<img alt="A family[^>]*>/)?.[0] ?? "", manifest: r.imageManifest.find((i) => i.slot === "hero") };
  };

  it.each([
    [1200, 675, 289],
    [1200, 340, 145],
    [600, 450, 385],
  ])("places a %i×%i file at 513 wide and %i high, shrinking on phones", (width, height, shown) => {
    const { tag, manifest } = heroTag({ width, height });
    expect(tag).toContain(`height="${shown}"`);
    expect(tag).toContain('width="513"');
    expect(tag).toContain("max-width: 100%");
    // The developer hosts the file itself, at its own size.
    expect(manifest).toMatchObject({ width, height });
  });
});

describe("golden snapshots", () => {
  it.each(LEGACY_KEYS)("%s renders identically to the golden file", (key) => {
    expect(build(key).html).toMatchSnapshot();
  });
});

describe("text style × image placement", () => {
  const imgs = (html: string) => [...contentOf(html).matchAll(/<img alt="([^"]*)"[^>]*>/g)].map((m) => m[1]);
  const at = (html: string, needle: string) => contentOf(html).indexOf(needle);

  it("renders the stored keys of the four old layouts byte for byte as their new names", () => {
    expect(build("standard-with-image").html).toBe(build("plain+standard").html);
    expect(build("standard-no-image").html).toBe(build("plain+none").html);
    expect(build("with-bullets").html).toBe(build("bullets+none").html);
    expect(build("with-icons").html).toBe(build("icons+none").html);
  });

  it("puts no image in a no-image email", () => {
    for (const text of ["plain", "bullets", "icons"])
      expect(imgs(build(`${text}+none`).html).filter((alt) => alt === hero.alt || alt === spot.alt)).toEqual([]);
  });

  it("puts the standard image full width under the opening, above the bullets", () => {
    const html = build("bullets+standard").html;
    expect(imgs(html)).toEqual([hero.alt]);
    expect(html).toContain('width="513"');
    expect(at(html, hero.alt)).toBeGreaterThan(at(html, email().body.opening.text.slice(0, 20)));
    expect(at(html, hero.alt)).toBeLessThan(at(html, '<ul class="fixed-ul"'));
  });

  it.each([
    ["spot_left", "image first"],
    ["spot_right", "text first"],
  ])("puts a %s image beside the opening in stacking columns, %s", (image, order) => {
    const html = build(`plain+${image}`).html;
    const row = contentOf(html).match(/<table class="row"[\s\S]*?<\/table>\n<\/th>\n<\/tr>|<table class="row"[\s\S]*?<\/tr>\n<\/tbody>\n<\/table>/)?.[0] ?? "";
    expect(imgs(html)).toEqual([spot.alt]);
    expect(row).toContain(spot.src);
    expect(row).toContain(email().body.opening.text.slice(0, 20));
    expect(row.match(/<th class="small-12 columns"/g)).toHaveLength(2);
    expect(row).toContain('width="170"');
    // Stacked on a phone the cell is full width; the CSS width keeps the image at 170.
    expect(row).toContain("width: 170px; height: auto;");
    const imageFirst = row.indexOf(spot.src) < row.indexOf(email().body.opening.text.slice(0, 20));
    expect(imageFirst).toBe(order === "image first");
    // The phone-only gap between the stacked cells.
    expect(row).toContain('class="spacer visible-xs"');
    expect(check(build(`plain+${image}`), `plain+${image}`).errors).toEqual([]);
  });

  it("combines a spot image with icon rows", () => {
    const html = build("icons+spot_left").html;
    expect(imgs(html)).toEqual([spot.alt, ...icons.map((i) => i.alt)]);
    expect(build("icons+spot_left").imageManifest.map((i) => i.slot)).toEqual(["spot", "icon-1", "icon-2"]);
  });

  it("refuses a spot layout without its spot image", () => {
    for (const templateKey of ["plain+spot_right", "icons+spot_left"]) {
      const r = assemble({ templateKey, copy: email(), facts: heypoloFacts, disclaimerText: HEYPOLO_DISCLAIMER, hero, icons, footerSnippet: DEFAULT_FOOTER_SNIPPET });
      expect(check(r, templateKey).errors.map((e) => e.rule), templateKey).toContain("slot_missing");
    }
  });
});

describe("button colour", () => {
  it("is the export's red unless the team's rules give the email's kind another", () => {
    const base = { templateKey: "standard-no-image", copy: email(), facts: heypoloFacts, disclaimerText: HEYPOLO_DISCLAIMER, hero: null, footerSnippet: DEFAULT_FOOTER_SNIPPET };
    const red = assemble(base).html;
    expect(red).toContain("background: #E02F1F;");

    const blue = assemble({ ...base, ctaColour: "#3E5FFF" }).html;
    expect(blue).toContain("background: #3E5FFF;");
    expect(blue).toContain("border: 0 solid #3E5FFF;");
    expect(blue).not.toContain("#E02F1F");
    expect(blue.replaceAll("#3E5FFF", "#E02F1F")).toBe(red);
  });
});

describe("the button colour in a render's fingerprint", () => {
  it("is left out only when it gives the same bytes as no colour, for every template", async () => {
    const { KITS } = await import("@/server/templates/kits");
    const { fingerprintCtaColour } = await import("@/server/templates/sends");
    const base = { templateKey: "standard-no-image", copy: email(), facts: heypoloFacts, disclaimerText: HEYPOLO_DISCLAIMER, hero: null, footerSnippet: DEFAULT_FOOTER_SNIPPET };
    for (const kit of Object.keys(KITS)) {
      const none = assemble({ ...base, kit } as never).html;
      for (const colour of ["#E02F1F", "#00CFB6", "#3E5FFF"]) {
        const same = assemble({ ...base, kit, ctaColour: colour } as never).html === none;
        expect(fingerprintCtaColour(kit, colour) === undefined, `${kit} ${colour}`).toBe(same);
      }
    }
  });
});

describe("NordVPN's responsive pairs check", () => {
  it("reports an unpaired desktop-only block once", () => {
    const r = build("standard-no-image");
    const broken = { ...r, html: r.html.replace('<th class="expander"', '<div class="hidden-xs">x</div><th class="expander"') };
    expect(check(broken, "standard-no-image").errors.filter((e) => e.rule === "responsive_pair")).toHaveLength(1);
  });
});
