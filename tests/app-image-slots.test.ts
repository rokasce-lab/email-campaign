import { describe, expect, it } from "vitest";
import { campaignSpec } from "@/lib/spec/schema";
import { appImageSlots, approvedAppImages } from "@/lib/spec/app-images";
import { SPECS } from "@/lib/schemas/asset-specs";
import { fullSpec } from "./spec-fixtures";

const spec = (channels: string[], visuals: Record<string, unknown>) =>
  campaignSpec.parse({ ...fullSpec({ channels: channels as never }), visuals });

describe("modal and content card image slots", () => {
  it("asks a modal with a standard visual for one 1200×900 image", () => {
    const slots = appImageSlots(spec(["email", "modal"], { modal: { requirement: { choice: "standard", other: "" } } }));
    expect(slots).toEqual([{ channel: "modal", kind: "modal_standard", label: "Modal visual" }]);
    expect(SPECS[slots[0].kind].sizes).toEqual([{ width: 1200, height: 900 }]);
  });

  it("asks an image-only content card for the tall 1200×1671 image", () => {
    const slots = appImageSlots(spec(["content_card"], { content_card: { requirement: { choice: "image_only", other: "" } } }));
    expect(slots).toEqual([{ channel: "content_card", kind: "card_image_only", label: "Content card image-only visual" }]);
    expect(SPECS[slots[0].kind].sizes).toEqual([{ width: 1200, height: 1671 }]);
  });

  it("asks for nothing without a visual: no pick, No visual needed, Other, or the channel not ticked", () => {
    expect(appImageSlots(spec(["modal", "content_card"], {}))).toEqual([]);
    expect(appImageSlots(spec(["modal"], { modal: { requirement: { choice: "standard", other: "" }, noVisual: true } }))).toEqual([]);
    expect(appImageSlots(spec(["modal"], { modal: { requirement: { choice: "other", other: "A banner" } } }))).toEqual([]);
    expect(appImageSlots(spec(["email"], { modal: { requirement: { choice: "standard", other: "" } } }))).toEqual([]);
  });
});

describe("the image a message preview shows", () => {
  it("is the approved image of the slot the current visual choice asks for", () => {
    const s = spec(["modal", "content_card"], {
      modal: { requirement: { choice: "standard", other: "" } },
      content_card: { requirement: { choice: "standard", other: "" } },
    });
    const rows = [
      { kind: "modal_image_only" as const, status: "approved", version: { id: "tall" } },
      { kind: "modal_standard" as const, status: "approved", version: { id: "modal" } },
      { kind: "card_standard" as const, status: "in_review", version: { id: "card" } },
    ];
    expect(approvedAppImages(s, rows)).toEqual({ modal: "modal" });
  });
});
