import { describe, expect, it } from "vitest";
import { canonicalTemplateKey, layoutOfKey, TEMPLATE_KEYS } from "@/lib/email-layout";
import { describeTemplate } from "@/server/ai/prompt";
import { briefTags } from "@/server/ai/exemplars";
import { briefPayload } from "@/lib/schemas/brief";
import { templateFor } from "@/server/templates/registry";

const limits = { bulletsMax: 4, copyOnVisualWordsMax: 8 } as Parameters<typeof describeTemplate>[1];

describe("template keys", () => {
  it("has one key for every text style with every image", () => {
    expect(TEMPLATE_KEYS).toHaveLength(12);
    expect(TEMPLATE_KEYS.every((k) => templateFor(k)?.key === k)).toBe(true);
  });

  it.each([
    ["standard-with-image", "plain+standard"],
    ["standard-no-image", "plain+none"],
    ["with-bullets", "bullets+none"],
    ["with-icons", "icons+none"],
  ])("reads the old key %s as %s", (old, key) => {
    expect(canonicalTemplateKey(old)).toBe(key);
    expect(templateFor(old)?.key).toBe(key);
  });

  it("knows no key the app never had", () => {
    expect(layoutOfKey("two-column")).toBeNull();
    expect(layoutOfKey("plain+banner")).toBeNull();
    expect(templateFor("")).toBeNull();
  });
});

describe("examples for the copy prompt", () => {
  it("tag an old key and its new name the same", () => {
    const tagged = (templateKey: string) => briefTags(briefPayload.parse({ campaignName: "x", templateKey }));
    expect(tagged("with-bullets")).toContain("template:bullets+none");
    expect(tagged("bullets+none")).toContain("template:bullets+none");
  });
});

describe("what the copy prompt says the template holds", () => {
  it("asks for bullet copy for bullets and for icons, and none for plain text", () => {
    expect(describeTemplate("bullets+none", limits)).toContain("a bullet list (up to 4");
    expect(describeTemplate("icons+standard", limits)).toMatch(/icon rows \(up to 4\): each is a bullet in `bullets`/);
    expect(describeTemplate("plain+spot_left", limits)).toContain("`bullets` must be []");
  });

  it("gives a hero a line of copy and a spot image none", () => {
    expect(describeTemplate("plain+standard", limits)).toContain("`copyOnVisual` is the line on it");
    expect(describeTemplate("bullets+spot_right", limits)).toContain("spot illustration sits beside the opening");
    expect(describeTemplate("bullets+spot_right", limits)).toContain('`copyOnVisual` must be ""');
  });

  it("reads an old key the same way as its new name", () => {
    expect(describeTemplate("with-icons", limits).replace("with-icons", "")).toBe(
      describeTemplate("icons+none", limits).replace("icons+none", ""),
    );
  });
});
