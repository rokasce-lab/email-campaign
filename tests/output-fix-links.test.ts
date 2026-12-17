import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FIX_LINKS, fixTarget } from "@/lib/output-fix-links";

const sources = ["src/server/templates/validate.ts", "src/server/guardrails/lint.ts"].map((p) => readFileSync(p, "utf8"));

const emitted = new Set<string>([
  ...[...sources[0].matchAll(/(?:fail|warn)\(\s*"(\w+)"/g)].map((m) => m[1]),
  ...[...sources[1].matchAll(/^\s*"((?:subject|preheader)_\w+)",$/gm)].map((m) => m[1]),
]);

/** Rules with no step to send people to: a template or HTML fault, or the finding says what to do. */
const NO_LINK = new Set([
  "html_size",
  "html_tag_balance",
  "responsive_pair",
  "dark_mode_white_text",
  "design_system_spacing",
  "design_system_text_style",
  "design_system_wrapper",
  "snippet_existence_unverified",
]);

describe("fixTarget", () => {
  it("finds every rule the validator emits, or lists it as deliberately without a link", () => {
    expect(emitted.size).toBeGreaterThan(30);
    for (const rule of emitted) {
      const linked = fixTarget("c1", rule) !== null;
      expect({ rule, linked, absentOnPurpose: NO_LINK.has(rule) }).toSatisfy(
        (r: { linked: boolean; absentOnPurpose: boolean }) => r.linked !== r.absentOnPurpose,
      );
    }
  });

  it("has no table key for a rule the validator never emits", () => {
    for (const key of Object.keys(FIX_LINKS)) {
      const stem = key.replace(/\*$/, "");
      expect([...emitted].some((r) => (key.endsWith("*") ? r.startsWith(stem) : r === key))).toBe(true);
    }
  });

  it("numbers the step and names the tab and field", () => {
    expect(fixTarget("c1", "utm_missing")).toEqual({
      href: "/campaigns/c1/details?focus=ctaUrl",
      text: "Fix in Step 1 · CTA URL",
    });
    expect(fixTarget("c1", "hero_size")).toEqual({ href: "/campaigns/c1/visuals", text: "Fix in Step 2 · Hero image" });
  });

  it("matches the footer snippet rules by prefix", () => {
    expect(fixTarget("c1", "footer_snippet_missing")?.href).toBe("/campaigns/c1/details");
    expect(fixTarget("c1", "footer_snippet_duplicate")?.href).toBe("/campaigns/c1/details");
  });
});
