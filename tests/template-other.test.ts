import { describe, expect, it } from "vitest";
import { campaignSpec } from "@/lib/spec/schema";
import { detailsGaps, emailLayoutOf } from "@/lib/spec/rules";
import { specToBrief } from "@/lib/spec/to-brief";
import { detailsContext, emailIsTextOnly } from "@/lib/spec/visuals";
import { emailImageSlots } from "@/server/templates/image-slots";
import { withTemplateNote } from "@/lib/preview-html";
import { fullSpec } from "./spec-fixtures";

const withOther = (description: string | null, over: Record<string, unknown> = {}) =>
  fullSpec({ emailTemplate: { text: "", image: "", otherTemplate: description, ...over } as never });

const templateGaps = (spec: ReturnType<typeof fullSpec>) =>
  detailsGaps(spec, null, "nordvpn").filter((g) => g.path.startsWith("details.emailTemplate"));

describe("Other email template", () => {
  it("is a gap until it is described, and picking it drops the text style and image gaps", () => {
    expect(templateGaps(withOther(""))).toEqual([
      { path: "details.emailTemplate.otherTemplate", message: "Template description is required." },
    ]);
    expect(templateGaps(withOther("   "))).toHaveLength(1);
    expect(templateGaps(withOther("Two columns, product shot on the left"))).toEqual([]);
  });

  it("still asks for text style and image when Other is not picked", () => {
    expect(templateGaps(withOther(null)).map((g) => g.path)).toEqual([
      "details.emailTemplate.text",
      "details.emailTemplate.image",
    ]);
  });

  it("is built on the plain, no-image layout", () => {
    const spec = withOther("Two columns");
    expect(emailLayoutOf(spec.details)).toEqual({ text: "plain", image: "none" });
    expect(specToBrief(spec).templateKey).toBe("plain+none");
    expect(emailImageSlots(spec)?.slots).toEqual([]);
  });

  it("keeps Step 2 asking for a visual, which a plain text-only template does not", () => {
    expect(emailIsTextOnly(withOther("Two columns"))).toBe(false);
    expect(emailIsTextOnly(fullSpec({ emailTemplate: { text: "plain", image: "none" } as never }))).toBe(true);
  });

  it("gives the description to the copy and the visual prompts", () => {
    const spec = withOther("Two columns");
    expect(specToBrief(spec).contextForAi).toContain("Two columns");
    expect(detailsContext(spec)).toContain("Email template: Other: Two columns");
  });

  it("puts the description on the preview and leaves a layout template's preview alone", () => {
    const html = "<html><body><p>Hi</p></body></html>";
    expect(withTemplateNote(html, "Two <columns>")).toContain("Requested: Two &lt;columns&gt;");
    expect(withTemplateNote(html, null)).toBe(html);
  });

  it("leaves a stored campaign from before Other unchanged", () => {
    const stored = campaignSpec.parse({ details: { emailTemplate: { text: "bullets", image: "standard" } } });
    expect(stored.details.emailTemplate.otherTemplate).toBeNull();
    expect(emailLayoutOf(stored.details)).toEqual({ text: "bullets", image: "standard" });
  });
});
