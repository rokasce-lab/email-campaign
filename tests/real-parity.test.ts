import * as cheerio from "cheerio";
import { describe, expect, it } from "vitest";
import type { Badge } from "@/lib/spec/badge";
import type { EmailCopy } from "@/lib/schemas/copy";
import { assemble, DEFAULT_FOOTER_SNIPPET } from "@/server/templates/assemble";
import { BADGE_LOOKS, BADGE_STRIP_MARK, badgeStrip, bullets, iconRow } from "@/server/templates/blocks";
import { heypoloEmail, heypoloFacts } from "./fixtures";
import { byName } from "./real-emails";

/**
 * The blocks against the team's real emails. Every expected byte is cut from
 * the committed files and every per-campaign value is read from the same cut,
 * so a block that drifts from what the team sends fails here. NordPass is not
 * used: another product's builder made it, so its markup is not this design.
 */

const sliceFrom = (html: string, start: string | RegExp, end: string) => {
  const from = typeof start === "string" ? html.indexOf(start) : html.search(start);
  expect(from, `${start} in the email`).toBeGreaterThanOrEqual(0);
  const to = html.indexOf(end, from);
  expect(to, `${end} after it`).toBeGreaterThan(from);
  return html.slice(from, to + end.length);
};

describe("the badge strip", () => {
  const cases: Array<{ badge: Badge; email: string; normalise: (strip: string) => string; named: string }> = [
    { badge: "black_friday", email: "V-Billings_26Q4_BF", normalise: (s) => s, named: "none" },
    {
      badge: "personal_offer",
      email: "V-Billings_26Q4_October_EB2",
      // The email's icon alt is a sentence about its own campaign. The app's is empty: the icon is decoration and the label is the text.
      normalise: (s) => s.replace(/alt="[^"]*"/, 'alt=""'),
      named: "icon alt",
    },
  ];

  for (const { badge, email, normalise, named } of cases) {
    const html = byName(email).html;
    // Cut from the div's own start, so the export's indent before it is not part of the strip.
    const strip = sliceFrom(html, '<div style="background-color:', "</div>\r\n");
    const tagged = strip.match(/\{% translation \w+ %\}[^{]*\{% endtranslation %\}/)![0];

    it(`${badge} is ${email}'s strip, byte for byte (normalised: ${named})`, () => {
      expect(badgeStrip(badge, tagged)).toBe(normalise(strip));
    });

    it(`${badge} has the label the real email prints`, () => {
      expect(tagged.replace(/\{%[^%]*%\}/g, "")).toBe(BADGE_LOOKS[badge].label);
    });
  }

  const firstChildOfCard = (html: string) => {
    const $ = cheerio.load(html);
    const strips = $("div").filter((_, el) => ($(el).attr("style") ?? "").includes(BADGE_STRIP_MARK));
    expect(strips).toHaveLength(1);
    const card = strips.parent();
    return {
      card: card.is("td"),
      first: card.children().first().is(strips),
      contentBelow: card.children("table.row").has("th.content").length,
    };
  };

  const copy = heypoloEmail() as EmailCopy;
  const assembled = (badge: Badge) =>
    assemble({
      templateKey: "standard-no-image",
      copy,
      facts: heypoloFacts,
      disclaimerText: null,
      hero: null,
      footerSnippet: DEFAULT_FOOTER_SNIPPET,
      badge,
    }).html;

  for (const { badge, email } of cases) {
    it(`${badge} sits where the real email puts it: first in the white card, above the content`, () => {
      const placement = { card: true, first: true, contentBelow: 1 };
      expect(firstChildOfCard(byName(email).html)).toEqual(placement);
      expect(firstChildOfCard(assembled(badge))).toEqual(placement);
    });
  }
});

describe("the icon row", () => {
  const html = byName("V-Onboarding").html;
  const rows = [...html.matchAll(/<div><img [\s\S]*?<\/div>\r\n<\/div>/g)].map((m) => m[0]);

  it("is found in all three rows of the onboarding email", () => {
    expect(rows).toHaveLength(3);
  });

  rows.forEach((real, i) => {
    it(`row ${i + 1} is the app's row, byte for byte once line ends are LF`, () => {
      const attr = (name: string) => real.match(new RegExp(`<img [^>]*?\\b${name}="([^"]*)"`))![1];
      const lead = real.match(/<p class="h4 fwr lead" style="[^"]*">([\s\S]*?)<\/p>/)![1];
      const text = real.match(/<p style="[^"]*">([\s\S]*?)<\/p>/)![1];
      const row = iconRow({
        icon: { src: attr("src"), alt: attr("alt"), title: attr("title") },
        lead,
        text,
      });
      expect(row).toBe(real.replaceAll("\r\n", "\n"));
    });
  });
});

describe("the list item", () => {
  for (const email of ["V-DedicatedIP", "V-Xsell-Incogni"]) {
    const reals = byName(email).html.match(/^<li [^\n]*<\/li>\r?$/gm) ?? [];

    it(`${email}: every <li> is the app's, tag and text`, () => {
      expect(reals.length).toBeGreaterThan(0);
      for (const real of reals) {
        const $real = cheerio.load(real.trim(), null, false);
        const lines = bullets([{ lead: "", text: $real.text() }]).split("\n");
        const app = lines.find((l) => l.startsWith("<li "))!;
        expect(app.slice(0, app.indexOf(">") + 1)).toBe(real.slice(0, real.indexOf(">") + 1));
        expect(cheerio.load(app, null, false).text()).toBe($real.text());
        expect(app.endsWith("</li>")).toBe(true);
      }
    });
  }
});
