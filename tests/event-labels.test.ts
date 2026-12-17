import { describe, expect, it } from "vitest";
import { describeEvent } from "@/lib/event-labels";
import { STATE_LABELS } from "@/server/workflow/states";
import { GATE_REQUIREMENTS } from "@/server/workflow/gates";

/**
 * The Activity tab reads as sentences. The machine key and the raw payload
 * stay behind a disclosure; what a reader sees names the person, the action
 * and the labelled state — never `campaign.transition` or `COPY_REVIEW`.
 */
describe("describeEvent", () => {
  it("labels both ends of a transition", () => {
    expect(
      describeEvent("campaign.transition", { from: "COPY_REVIEW", to: "OUTPUT" }, "Anna"),
    ).toBe(
      `Anna moved the campaign from ${STATE_LABELS.COPY_REVIEW} to ${STATE_LABELS.OUTPUT}`,
    );
  });

  it("says, in the panel's own words, that what was set aside at Copywriter review applies again", () => {
    expect(describeEvent("rule.exceptions_lapsed", { exceptionIds: ["a", "b"], count: 2, to: "PREVIEW" }, null)).toBe(
      `The campaign went back to ${STATE_LABELS.PREVIEW}, so 2 guardrails set aside at Copywriter review apply again`,
    );
    expect(describeEvent("rule.exceptions_lapsed", { exceptionIds: ["a"], count: 1, to: "DETAILS" }, null)).not.toMatch(/PREVIEW|DETAILS|rule\./);
  });

  it("says where a campaign was paused and resumed, and reads an old move into PAUSED", () => {
    expect(describeEvent("campaign.paused", { at: "OUTPUT" }, "Anna")).toBe(
      `Anna paused the campaign at ${STATE_LABELS.OUTPUT}`,
    );
    expect(describeEvent("campaign.resumed", { at: "DETAILS" }, "Anna")).toBe(
      `Anna resumed the campaign at ${STATE_LABELS.DETAILS}`,
    );
    expect(describeEvent("campaign.transition", { from: "OUTPUT", to: "PAUSED" }, "Anna")).toBe(
      `Anna moved the campaign from ${STATE_LABELS.OUTPUT} to Paused`,
    );
  });

  it("names the gate on a sign-off without doubling the suffix", () => {
    const line = describeEvent("approval.recorded", { gate: "copy" }, "Anna");
    expect(line.startsWith("Anna signed off the ")).toBe(true);
    expect(line).not.toContain("sign-off sign-off");
    expect(line.toLowerCase()).toContain(
      GATE_REQUIREMENTS.copy.label.replace(/ sign-off$/, "").toLowerCase(),
    );
  });

  it("names a sign-off the five-step workflow retired, from an older campaign's history", () => {
    expect(describeEvent("approval.recorded", { gate: "html_qa" }, "Dev")).toBe(
      "Dev signed off the QA",
    );
    expect(describeEvent("approval.voided", { gate: "visuals" }, null)).toMatch(/^Visuals sign-off voided/);
  });

  it("pluralises counts", () => {
    expect(describeEvent("content.items_created", { created: 34 }, "Anna")).toBe(
      "Anna created 34 copy items from the brief",
    );
    expect(describeEvent("content.items_created", { created: 1 }, "Anna")).toBe(
      "Anna created 1 copy item from the brief",
    );
  });

  it("says approved copy went back to review, and why", () => {
    expect(describeEvent("content.items_reopened", { contentItemIds: ["a", "b"] }, "Anna")).toBe(
      "2 approved copy items went back to review because the details changed after they were confirmed",
    );
    expect(describeEvent("content.items_reopened", { contentItemIds: ["a"] }, "Anna")).toMatch(
      /^An approved copy item went back to review/,
    );
  });

  it("names the role in plain words for an account change", () => {
    expect(
      describeEvent(
        "user.role_changed",
        { email: "dev@nordsec.com", from: "designer", to: "developer" },
        "Anna",
      ),
    ).toBe("Anna changed dev@nordsec.com from Designer to Email developer");
    expect(
      describeEvent("user.deactivated", { email: "dev@nordsec.com" }, "Anna"),
    ).toContain("history is unchanged");
    expect(
      describeEvent("user.renamed", { email: "dev@nordsec.com" }, "Anna"),
    ).toBe("Anna renamed dev@nordsec.com");
  });

  it("attributes AI versions to the AI, not the actor", () => {
    expect(
      describeEvent("version.created", { versionNo: 2, authorType: "ai" }, "Anna"),
    ).toBe("The AI wrote version 2 of an item");
  });

  it("falls back to a readable form of an unknown type", () => {
    expect(describeEvent("weird.thing_happened", null, null)).toBe(
      "The system · weird thing happened",
    );
  });

  it("tells an AI-made image from an upload and a placeholder from the model", () => {
    expect(describeEvent("asset.version_created", { filename: "hero.png", versionNo: 2 }, "Des")).toBe(
      "Des uploaded hero.png (version 2)",
    );
    expect(describeEvent("asset.version_created", { filename: "hero-ai.png", versionNo: 3, source: "ai" }, "Des")).toBe(
      "The AI produced hero-ai.png (version 3) for Des",
    );
    expect(
      describeEvent("asset.version_created", { filename: "hero-ai.png", versionNo: 4, source: "ai", placeholder: true }, "Des"),
    ).toBe("A placeholder produced hero-ai.png (version 4) for Des");
  });

  it("labels slot removal, restore and a failed generation", () => {
    expect(describeEvent("asset.slot_removed", { kind: "reference", label: "Mood" }, "Des")).toBe(
      "Des removed a reference image: Mood",
    );
    expect(describeEvent("asset.slot_removed", { kind: "icon", label: "Bullet icon 2" }, "Des")).toBe(
      "Des removed an image slot: Bullet icon 2",
    );
    expect(describeEvent("asset.version_restored", { filename: "hero.png", versionNo: 1 }, "Des")).toBe(
      "Des switched an image back to hero.png (version 1)",
    );
    expect(describeEvent("ai.visual_failed", { detail: "HTTP 400: safety system" }, "Des")).toBe(
      "Image generation failed: HTTP 400: safety system",
    );
  });
});
