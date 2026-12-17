import { describe, expect, it } from "vitest";
import { campaignSpec, type CampaignSpec } from "@/lib/spec/schema";
import { detailsGaps, FIELD_LABELS } from "@/lib/spec/rules";
import { specToBrief } from "@/lib/spec/to-brief";
import { VISUAL_SECTIONS, hasVisualFields, visualBrief, visualsFor, withTemplateRequirement } from "@/lib/spec/visuals";
import { fullSpec } from "./spec-fixtures";

const withEmail = (template: { text: string; image: string }, email: Record<string, unknown>): CampaignSpec => {
  const spec = fullSpec({ channels: ["email"], emailTemplate: template } as never);
  return campaignSpec.parse({ ...spec, visuals: { email } });
};

describe("the email requirement follows the Step 1 template", () => {
  const stored = (choice: string) => ({ requirement: { choice, other: "" } });

  it("replaces a template-derived value left over from another template", () => {
    const { spec, from } = withTemplateRequirement(withEmail({ text: "plain", image: "spot_right" }, stored("standard_illustration")));
    expect(visualsFor(spec, "email").requirement?.choice).toBe("spot_illustration");
    expect(from).not.toBeNull();
    const icons = withTemplateRequirement(withEmail({ text: "icons", image: "none" }, stored("standard_illustration")));
    expect(visualsFor(icons.spec, "email").requirement?.choice).toBe("icons");
  });

  it("tells the visual AI the current template's type even before Step 2 is reopened", () => {
    const stale = withEmail({ text: "plain", image: "spot_right" }, stored("standard_illustration"));
    expect(visualBrief(stale, "email").requirement).toMatch(/spot/i);
  });

  it("keeps a value that already matches, and a pick no template sets", () => {
    for (const choice of ["spot_illustration", "animated_gif", "mixed_illustration_photo", "other"]) {
      const { spec, from } = withTemplateRequirement(withEmail({ text: "plain", image: "spot_left" }, stored(choice)));
      expect(visualsFor(spec, "email").requirement?.choice).toBe(choice);
      expect(from).toBeNull();
    }
  });

  it("leaves a stale value alone when the new template names no visual", () => {
    const { spec, from } = withTemplateRequirement(withEmail({ text: "bullets", image: "none" }, stored("standard_illustration")));
    expect(visualsFor(spec, "email").requirement?.choice).toBe("standard_illustration");
    expect(from).toBeNull();
  });
});

describe("Step 2 fields nothing reads", () => {
  it("leaves the modal and content card requirement optional", () => {
    expect(VISUAL_SECTIONS.modal.requirement?.required).toBe(false);
    expect(VISUAL_SECTIONS.content_card.requirement?.required).toBe(false);
    expect(VISUAL_SECTIONS.email.requirement?.required).toBe(true);
  });

  it("has no icon URL field: slide-up has no section, and a stored value is ignored", () => {
    expect(hasVisualFields("slide_up")).toBe(false);
    const spec = campaignSpec.parse({ visuals: { slide_up: { iconUrl: "https://x" }, content_card: { iconUrl: "https://x" } } });
    expect(visualsFor(spec, "slide_up")).toEqual({});
    expect(visualsFor(spec, "content_card")).not.toHaveProperty("iconUrl");
  });
});

describe("a text-only email hides its visual fields from the AI", () => {
  const hidden = { requirement: { choice: "standard_illustration", other: "" }, description: "A fox in the snow", references: ["a1"] };

  it("sends no description, requirement or reference to the visual AI", () => {
    const brief = visualBrief(withEmail({ text: "plain", image: "none" }, hidden), "email");
    expect(brief).toMatchObject({ requirement: "", description: "", references: [] });
    const shown = visualBrief(withEmail({ text: "plain", image: "standard" }, hidden), "email");
    expect(shown).toMatchObject({ description: "A fox in the snow", references: ["a1"] });
  });

  it("keeps the hidden description out of the copy brief", () => {
    expect(specToBrief(withEmail({ text: "plain", image: "none" }, hidden)).contextForAi).not.toContain("fox");
    expect(specToBrief(withEmail({ text: "plain", image: "standard" }, hidden)).contextForAi).toContain("fox");
  });

  it("drops the image location when Image is none", () => {
    const at = (image: string) => {
      const spec = withEmail({ text: "icons", image }, {});
      spec.details.emailTemplate.imageLocation = "above the header";
      return spec;
    };
    expect(specToBrief(at("none")).contextForAi).not.toContain("above the header");
    expect(visualBrief(at("none"), "email").context.join("\n")).not.toContain("above the header");
    expect(specToBrief(at("standard")).contextForAi).toContain("above the header");
    expect(visualBrief(at("standard"), "email").context.join("\n")).toContain("above the header");
  });
});

describe("the offer duration content block", () => {
  const gapPaths = (spec: CampaignSpec) => detailsGaps(spec, null, "nordvpn").map((g) => g.path);

  // No real Braze block for the offer's countdown is known yet, so it is never required.
  it("is optional, with or without an offer duration", () => {
    const none = fullSpec();
    none.details.offerDuration = { choice: "", other: "" };
    none.details.contentBlock.offerDuration = "";
    expect(gapPaths(none)).toEqual([]);

    const picked = fullSpec();
    picked.details.contentBlock.offerDuration = "";
    expect(gapPaths(picked)).toEqual([]);
  });
});

describe("gap messages use the labels on the page", () => {
  it("names the footer, badge and disclaimer the way the form does", () => {
    const spec = fullSpec();
    spec.details.contentBlock.footer = "";
    spec.details.emailTemplate.badge = { choice: "other", other: "" };
    spec.details.disclaimer = { choice: "other", other: "" };
    const messages = detailsGaps(spec, null, "nordvpn").map((g) => g.message);
    expect(messages).toEqual(
      expect.arrayContaining([
        `${FIELD_LABELS.footer} is required.`,
        `${FIELD_LABELS.badge}: describe the other option.`,
        `${FIELD_LABELS.disclaimer}: describe the other option.`,
      ]),
    );
    expect(FIELD_LABELS).toMatchObject({ footer: "Footer", badge: "Reusable badge", disclaimer: "Disclaimer/Note" });
  });
});
