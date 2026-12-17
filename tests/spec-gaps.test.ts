import { describe, expect, it } from "vitest";
import { briefPayload } from "@/lib/schemas/brief";
import { describeSendPlan } from "@/lib/spec/rules";
import { campaignGaps, parseBriefVersion } from "@/lib/spec/gaps";
import { OPTION_LABELS, choiceText, optionLabel } from "@/lib/spec/labels";
import * as schema from "@/lib/spec/schema";
import { blankSpec } from "@/lib/spec/schema";
import { specToBrief } from "@/lib/spec/to-brief";
import { expectedCells } from "@/server/copy/expected-cells";
import { fullSpec } from "./spec-fixtures";

const KNOWN = ["standard-with-image", "standard-no-image", "with-bullets"];

describe("campaignGaps", () => {
  it("says the brief is not started when there is no version", () => {
    expect(campaignGaps(null, KNOWN, null, "nordvpn")).toEqual({ details: ["Brief not started"], visuals: [], preview: [] });
  });

  it("judges a spec version by the spec, not by the brief derived from it", () => {
    const spec = fullSpec();
    expect(campaignGaps({ payload: specToBrief(spec), spec }, KNOWN, null, "nordvpn")).toEqual({ details: [], visuals: [], preview: [] });
  });

  it("lists what a blank spec still needs, in words without a trailing full stop", () => {
    const spec = blankSpec();
    const { details } = campaignGaps({ payload: specToBrief(spec), spec }, KNOWN, null, "nordvpn");
    expect(details).toContain("Jira ticket is required");
    expect(details.some((g) => g.startsWith("Channels"))).toBe(false);
    expect(details.every((g) => !g.endsWith("."))).toBe(true);
  });

  it("lists the visuals step 2 still needs for the channels ticked in step 1", () => {
    const spec = { ...fullSpec({ channels: ["email", "push"] }), visuals: {} };
    expect(campaignGaps({ payload: specToBrief(spec), spec }, KNOWN, null, "nordvpn")).toEqual({
      details: [],
      visuals: ["Email: visual requirement is required"],
      preview: [],
    });
  });

  it("holds the hand-over to the copywriter when no built channel is ticked, and creates no copy cell", () => {
    const spec = fullSpec({ channels: ["push", "modal"] });
    const brief = specToBrief(spec);
    expect(campaignGaps({ payload: brief, spec }, KNOWN, null, "nordvpn").preview).toEqual([
      "Every other channel is written from the email of its send; this campaign has no Email ticked.",
    ]);
    expect(brief.touchpoints.map((t) => t.key)).toEqual(["main", "reminder_1", "reminder_2"]);
    expect(expectedCells(brief)).toEqual([]);
  });

  it("reads a spec stored before the Braze variable fields existed", () => {
    const { liquidPriceMonthly: _m, liquidPriceTotal: _t, liquidLink: _l, ...oldDeal } =
      fullSpec().details.deal;
    const stored = JSON.parse(JSON.stringify({ ...fullSpec(), details: { ...fullSpec().details, deal: oldDeal } }));
    const version = parseBriefVersion({ payload: specToBrief(fullSpec()), spec: stored });
    expect(version.spec?.details.deal.priceMonthly).toBe("$3.09");
    expect(version.spec?.details.deal.liquidPriceMonthly).toBe("");
    expect(campaignGaps(version, KNOWN, null, "nordvpn").details).toEqual([]);
  });

  it("asks what a marketing email is when Other is picked with no description, and only for marketing", () => {
    const other = { choice: "other" as const, other: "" };
    const marketing = fullSpec({ messageType: "marketing", marketingType: other });
    expect(campaignGaps({ payload: specToBrief(marketing), spec: marketing }, KNOWN, null, "nordvpn").details).toContain(
      "Marketing email: describe the other option",
    );
    const transactional = fullSpec({ messageType: "transactional", marketingType: other });
    expect(campaignGaps({ payload: specToBrief(transactional), spec: transactional }, KNOWN, null, "nordvpn").details).toEqual([]);
  });

  it("judges a version with no spec by the old brief rules", () => {
    const payload = briefPayload.parse({ campaignName: "Old" });
    const gaps = campaignGaps({ payload, spec: null }, KNOWN, null, "nordvpn");
    expect(gaps.details).toContain("Target group");
    expect(gaps.details).not.toContain("Jira ticket is required");
    expect(gaps.visuals).toEqual([]);
  });
});

describe("option labels", () => {
  const optionLists = Object.entries(schema)
    .filter(([name, v]) => name !== "SPEC_CHANNELS" && Array.isArray(v) && v.every((x) => typeof x === "string"))
    .map(([name, v]) => [name, v as unknown as readonly string[]] as const);

  it("finds the option lists in the schema", () => {
    expect(optionLists.map(([name]) => name).sort()).toEqual([
      "BADGES",
      "CARD_VISUALS",
      "DISCLAIMERS",
      "EMAIL_TEMPLATES",
      "EMAIL_VISUALS",
      "MARKETING_KINDS",
      "MESSAGE_TYPES",
      "OFFER_DURATIONS",
      "RETIRED_EMAIL_VISUALS",
      "SENDERS",
    ]);
  });

  it.each(optionLists)("labels every value of %s", (_name, values) => {
    for (const value of values) expect(optionLabel(value), value).not.toBe("");
  });

  it("has no label for the empty choice", () => {
    expect(Object.keys(OPTION_LABELS)).not.toContain("");
    expect(optionLabel("")).toBe("");
  });

  it("reads Other as the typed text", () => {
    expect(choiceText({ choice: "other", other: " Partner " })).toBe("Partner");
    expect(choiceText({ choice: "nordpass", other: "ignored" })).toBe("NordPass");
    expect(choiceText({ choice: "", other: "" })).toBe("");
  });
});

describe("describeSendPlan", () => {
  it("lists the sends a fixed offer duration gives", () => {
    expect(describeSendPlan(fullSpec())).toBe("5 days → Main, Reminder 1, Reminder 2");
    expect(describeSendPlan(fullSpec({ offerDuration: { choice: "three_days", other: "" } }))).toBe(
      "3 days → Main, Reminder",
    );
  });

  it("says plainly that any other duration creates the Main email alone", () => {
    expect(describeSendPlan(fullSpec({ offerDuration: { choice: "other", other: "2 days" } }))).toBe(
      'Main only. For "2 days", only the Main email is created; pick 5 or 3 days to get reminders.',
    );
    expect(describeSendPlan(blankSpec())).toBe("Main only. Pick 5 or 3 days to get reminders.");
  });
});
