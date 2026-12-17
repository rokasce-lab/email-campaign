import { describe, expect, it } from "vitest";
import { filterOptions, highlightIndex, matchRange, stepIndex } from "@/lib/filter-options";

const names = ["V-footer-general", "V-footer-socials", "Catalog_p23"];

describe("filterOptions", () => {
  it("lists everything until the user types, even with a filled value", () => {
    expect(filterOptions(names, "Catalog_p23", false)).toEqual(names);
  });
  it("lists everything when the text is cleared", () => {
    expect(filterOptions(names, "  ", true)).toEqual(names);
  });
  it("keeps options containing the text, ignoring case", () => {
    expect(filterOptions(names, "FOOTER", true)).toEqual(["V-footer-general", "V-footer-socials"]);
    expect(filterOptions(names, "zzz", true)).toEqual([]);
  });
});

describe("highlightIndex and stepIndex", () => {
  it("finds the current value, or nothing", () => {
    expect(highlightIndex(names, "Catalog_p23")).toBe(2);
    expect(highlightIndex(names, "other")).toBe(-1);
  });
  it("steps and wraps, starting from the ends when nothing is highlighted", () => {
    expect(stepIndex(-1, 3, 1)).toBe(0);
    expect(stepIndex(-1, 3, -1)).toBe(2);
    expect(stepIndex(2, 3, 1)).toBe(0);
    expect(stepIndex(0, 3, -1)).toBe(2);
    expect(stepIndex(0, 0, 1)).toBe(-1);
  });
});

describe("matchRange", () => {
  it("finds the typed text in an option, ignoring case and outer spaces", () => {
    expect(matchRange("V-footer-general-DnD_LOC", " dnd ")).toEqual([17, 20]);
    expect(matchRange("V-footer-general-DnD_LOC", "nordpass")).toEqual([-1, -1]);
    expect(matchRange("V-footer-general-DnD_LOC", "")).toEqual([-1, -1]);
  });
});
