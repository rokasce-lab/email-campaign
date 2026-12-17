import { describe, expect, it } from "vitest";
import { detailsGaps } from "@/lib/spec/rules";
import { assemble } from "@/server/templates/assemble";
import { fullSpec } from "./spec-fixtures";
import { NORDPASS_EXAMPLES } from "./nordpass-examples";

const withImage = (image: string) => {
  const spec = fullSpec();
  return { ...spec, details: { ...spec.details, emailTemplate: { ...spec.details.emailTemplate, image } } } as typeof spec;
};

describe("a layout the product's email template does not have", () => {
  it("is flagged on the image field in Step 1, for NordPass's spot images only", () => {
    const gaps = (image: string, kit: "nordvpn" | "nordpass") => detailsGaps(withImage(image), null, kit).filter((g) => g.path.startsWith("details.emailTemplate"));
    expect(gaps("spot_left", "nordpass")).toEqual([
      { path: "details.emailTemplate.image", message: "Spot image, left is not available for NordPass yet: no NordPass example has it. Pick another image." },
    ]);
    expect(gaps("spot_right", "nordpass")).toHaveLength(1);
    expect(gaps("standard", "nordpass")).toEqual([]);
    expect(gaps("spot_left", "nordvpn")).toEqual([]);
    const imageOnly = withImage("spot_right");
    imageOnly.details.emailTemplate.text = "";
    expect(detailsGaps(imageOnly, null, "nordpass").map((g) => g.message)).toContain(
      "Spot image, right is not available for NordPass yet: no NordPass example has it. Pick another image.",
    );
  });

  it("is refused by assembly, never swapped for another", () => {
    const ex = NORDPASS_EXAMPLES[0];
    expect(() => assemble({ ...ex.input, templateKey: "plain+spot_left" })).toThrow(
      "The NordPass email template has no Spot image, left layout yet. Pick another image in Campaign details.",
    );
    expect(() => assemble({ ...ex.input, templateKey: "plain+spot_left", kit: "nordvpn" })).not.toThrow();
  });
});
