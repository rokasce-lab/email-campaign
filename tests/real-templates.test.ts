import { describe, expect, it } from "vitest";
import { blocksIn } from "@/server/braze/content-blocks";
import { findUnbalancedTags } from "@/server/templates/tag-balance";
import { byName, templates } from "./real-emails";

/**
 * Six real templates from Braze UAT (added by Aiste, 26 Nov 2026). They are
 * evidence about how the team builds emails, so these tests pin what they show
 * rather than what the tool would prefer.
 */
const tagKeys = (s: string) => [...s.matchAll(/\{%\s*translation\s+([^\s%]+)\s*%\}/g)].map((m) => m[1]);

describe("the team's real templates", () => {
  it("are all here", () => {
    expect(templates).toHaveLength(6);
  });

  it("catches the DP-branch <p> left open in one branch and closed in another, in the four emails that have it", () => {
    const broken = ["V-Billings_26Q4_BF", "V-Billings_26Q4_October", "V-DedicatedIP", "V-Xsell-Incogni"];
    for (const t of templates) {
      const issues = findUnbalancedTags(t.html);
      if (broken.some((b) => t.name.startsWith(b))) {
        expect(issues.join(" "), t.name).toContain("leave different tags open: <p>");
      } else {
        expect(issues, t.name).toEqual([]);
      }
    }
  });

  it("tags the subject whenever the body is tagged, and not otherwise", () => {
    for (const t of templates) {
      expect(tagKeys(t.subject).length > 0, t.name).toBe(tagKeys(t.html).length > 0);
    }
  });

  it("tags each DP branch on its own key, never one tag across both", () => {
    const keys = tagKeys(byName("V-Billings_26Q4_October").html);
    expect(keys.some((k) => k.endsWith("_DP"))).toBe(true);
    expect(keys.some((k) => k.endsWith("_noDP"))).toBe(true);
  });

  it("names the fonts pack in four of the five NordVPN emails, and a footer block in every email", () => {
    const vpn = templates.filter((t) => t.name.startsWith("V-"));
    expect(vpn.filter((t) => blocksIn(t.html).includes("V-Asian_Fonts_Pack_LOC"))).toHaveLength(4);
    for (const t of templates) expect(blocksIn(t.html).some((b) => /footer/i.test(b)), t.name).toBe(true);
  });
});
