import { describe, expect, it } from "vitest";
import { campaignSpec } from "@/lib/spec/schema";
import { visualsFor, visualsGaps } from "@/lib/spec/visuals";
import { fullSpec } from "./spec-fixtures";

const withChannels = (visuals: Record<string, unknown>) =>
  campaignSpec.parse({
    ...fullSpec({ channels: ["email", "modal", "content_card", "ucp_banner"] }),
    visuals: { email: { requirement: { choice: "standard_size" }, description: "", references: [] }, ...visuals },
  });

describe("No visual needed", () => {
  it("no longer asks for a modal or content card requirement, which nothing downstream reads", () => {
    expect(visualsGaps(withChannels({}))).toEqual([]);
  });

  it("waives the requirement on the channels that were marked", () => {
    const spec = withChannels({ modal: { noVisual: true }, content_card: { noVisual: true }, ucp_banner: { noVisual: true } });
    expect(visualsGaps(spec)).toEqual([]);
    expect(visualsFor(spec, "ucp_banner").noVisual).toBe(true);
  });

  it("reads a spec saved before the box existed as visual needed", () => {
    const old = withChannels({ modal: { requirement: { choice: "standard", other: "" }, description: "x", references: [] } });
    expect(visualsFor(old, "modal").noVisual).toBe(false);
    expect(visualsFor(old, "ucp_banner").noVisual).toBe(false);
    expect(visualsGaps(old)).toEqual([]);
  });

  it("asks nothing for an email whose template has no image or icons", () => {
    const email = (text: string, image: string) =>
      visualsGaps(
        campaignSpec.parse({
          ...fullSpec({ channels: ["email"] }),
          details: { ...fullSpec({ channels: ["email"] }).details, emailTemplate: { text, image } },
          visuals: { email: { description: "", references: [] } },
        }),
      ).map((g) => g.path);
    expect(email("bullets", "none")).toEqual([]);
    expect(email("plain", "none")).toEqual([]);
    expect(email("icons", "none")).toEqual(["visuals.email.requirement"]);
    expect(email("bullets", "spot_left")).toEqual(["visuals.email.requirement"]);
  });
});
