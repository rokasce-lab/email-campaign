import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LintList } from "@/components/lint-list";
import type { LintFinding } from "@/lib/schemas/copy";
import { fullSpec } from "./spec-fixtures";

const finding = (span: string): LintFinding => ({
  rule: "numeric_grounding",
  level: "fail",
  detail: `The number "${span}" is not in the brief fact sheet. Add it to the fact sheet if it is real, or remove it.`,
  fieldPath: "body",
  span,
});

const deal = fullSpec().details.deal;
const offered = (span: string, d: typeof deal | null) =>
  renderToStaticMarkup(
    createElement(LintList, { findings: [finding(span)], addFact: { deal: d, onAdd: () => {} } }),
  ).includes(`Add “${span}” to the fact sheet`);

describe("the add-to-fact-sheet offer on a grounding failure", () => {
  it("is not offered for a number no empty Deal field fits, and the guidance stays", () => {
    expect(offered("30", deal)).toBe(false);
    expect(offered("$4.89", deal)).toBe(false);
    const html = renderToStaticMarkup(
      createElement(LintList, { findings: [finding("30")], addFact: { deal, onAdd: () => {} } }),
    );
    expect(html).toContain("Add it to the fact sheet if it is real, or remove it.");
  });

  it("is offered when the value fits an empty Deal field", () => {
    expect(offered("$4.89", { ...deal, priceTotal: "" })).toBe(true);
  });

  it("is offered for any value on a campaign without a spec", () => {
    expect(offered("30", null)).toBe(true);
  });
});
