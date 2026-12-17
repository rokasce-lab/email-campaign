import { describe, expect, it } from "vitest";
import { OPTION_HINTS, choiceText } from "@/lib/spec/labels";
import { CARD_VISUALS, EMAIL_VISUALS, campaignSpec, type CampaignSpec } from "@/lib/spec/schema";
import { VISUAL_SECTIONS, requirementOptions, visualBrief, visualsGaps, withTemplateRequirement } from "@/lib/spec/visuals";
import { emailImageSlots } from "@/server/templates/image-slots";
import { fullSpec } from "./spec-fixtures";

/** `plain+standard` picks the two choices; an old single pick such as `spot_image` is stored the way specs saved before them were. */
const specWith = (template: string, requirement: string): CampaignSpec => {
  const [text, image] = template.split("+");
  const emailTemplate = image ? { text, image } : { template: { choice: template, other: "" } };
  const spec = fullSpec({ emailTemplate } as never);
  return { ...spec, visuals: { ...spec.visuals, email: { requirement: { choice: requirement, other: "" } } } } as never;
};

describe("a line under each visual requirement", () => {
  it("covers every option the form offers, plus Other", () => {
    for (const value of [...EMAIL_VISUALS, ...CARD_VISUALS, "other"] as const)
      expect(OPTION_HINTS[value], value).toBeTruthy();
  });

  it("offers the team's five email visual types, in their guide's words", () => {
    expect(VISUAL_SECTIONS.email.requirement?.options.map((o) => choiceText({ choice: o, other: "" }))).toEqual([
      "Icons",
      "Spot illustration",
      "Standard illustration",
      "Animated GIF",
      "Mixed: illustration + photo",
    ]);
    expect(OPTION_HINTS.icons).toBe(
      "A graphic symbol that represents an object or a function; used to complement the text, depict a process or steps, instruct readers.",
    );
    expect(OPTION_HINTS.animated_gif).toBe("A looping series of images; up to 1 MB.");
  });

  it("leaves the modal and content card options as they were", () => {
    expect(VISUAL_SECTIONS.modal.requirement?.options).toEqual(["standard", "image_only"]);
    expect(VISUAL_SECTIONS.content_card.requirement?.options).toEqual(["standard", "image_only"]);
  });
});

describe("an email visual picked before the team's types", () => {
  it.each([
    ["standard_size", "Standard size visual (older choice)"],
    ["signature_photo", "Signature photo (older choice)"],
    ["email_icons", "Email icons (older choice)"],
  ])("%s still parses, reads as %s, shows as picked and is no gap", (old, label) => {
    const spec = campaignSpec.parse(specWith("standard_with_image", old));
    expect(spec.visuals.email?.requirement.choice).toBe(old);
    expect(visualBrief(spec, "email").requirement).toBe(label);
    expect(requirementOptions(VISUAL_SECTIONS.email, old)).toContain(old);
    expect(visualsGaps(spec)).toEqual([]);
  });

  it("is not offered to a new pick", () => {
    expect(requirementOptions(VISUAL_SECTIONS.email, "")).not.toContain("standard_size");
  });
});

describe("the email requirement from the template", () => {
  it.each([
    ["plain+standard", "standard_illustration"],
    ["bullets+smaller", "standard_illustration"],
    ["plain+spot_left", "spot_illustration"],
    ["icons+spot_right", "spot_illustration"],
    ["icons+none", "icons"],
    ["standard_with_image", "standard_illustration"],
    ["spot_image", "spot_illustration"],
  ] as const)("fills an empty requirement for %s", (template, expected) => {
    const { spec, from } = withTemplateRequirement(specWith(template, ""));
    expect(spec.visuals.email?.requirement.choice).toBe(expected);
    expect(from).not.toBeNull();
  });

  it.each(["plain+none", "bullets+none", "standard_bullets", "standard_no_image"] as const)("leaves %s empty", (template) => {
    const { spec, from } = withTemplateRequirement(specWith(template, ""));
    expect(spec.visuals.email?.requirement.choice).toBe("");
    expect(from).toBeNull();
  });

  it("never replaces a pick the requester already made", () => {
    const { spec, from } = withTemplateRequirement(specWith("standard_with_image", "animated_gif"));
    expect(spec.visuals.email?.requirement.choice).toBe("animated_gif");
    expect(from).toBeNull();
  });
});

describe("the image slots the template will need", () => {
  it.each([
    ["plain+standard", ["Hero image (1200×675)"]],
    ["bullets+smaller", ["Hero image (1200×675)"]],
    ["plain+spot_left", ["Spot image (340×340)"]],
    ["icons+spot_right", ["Spot image (340×340)", "Bullet icons, picked from the team's set"]],
    ["bullets+none", []],
    ["standard_with_image", ["Hero image (1200×675)"]],
    ["spot_image", ["Spot image (340×340)"]],
  ])("names what %s needs", (template, slots) => {
    expect(emailImageSlots(specWith(template, ""))?.slots).toEqual(slots);
  });

  it("names nothing until both choices are made", () => {
    expect(emailImageSlots(specWith("plain+", ""))).toBeNull();
  });
});
