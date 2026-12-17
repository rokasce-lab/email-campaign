import { describe, expect, it } from "vitest";
import { adfToText } from "@/lib/adf-text";

const text = (t: string) => ({ type: "text", text: t });
const p = (...content: unknown[]) => ({ type: "paragraph", content });

describe("adfToText", () => {
  it("puts headings, paragraphs and list items on their own lines", () => {
    const doc = {
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 2 }, content: [text("GENERAL ISSUE / EPIC")] },
        p(text("Goal - "), { type: "text", text: "drive trials", marks: [{ type: "strong" }] }),
        {
          type: "bulletList",
          content: [
            { type: "listItem", content: [p(text("Timing: Launch - W51"))] },
            { type: "listItem", content: [p(text("Audience"), { type: "hardBreak" }, text("all users"))] },
          ],
        },
      ],
    };
    expect(adfToText(doc)).toBe("GENERAL ISSUE / EPIC\nGoal - drive trials\nTiming: Launch - W51\nAudience\nall users");
  });

  it("joins table cells with a bar, one row per line", () => {
    const cell = (t: string) => ({ type: "tableCell", content: [p(text(t))] });
    const doc = {
      type: "doc",
      content: [
        {
          type: "table",
          content: [
            { type: "tableRow", content: [cell("Plan"), cell("Price")] },
            { type: "tableRow", content: [cell("1y"), cell("2.99")] },
          ],
        },
      ],
    };
    expect(adfToText(doc)).toBe("Plan | Price\n1y | 2.99");
  });

  it("degrades mentions, emoji and cards to their text or address", () => {
    const doc = {
      type: "doc",
      content: [
        p(
          { type: "mention", attrs: { id: "1", text: "@Jane" } },
          text(" "),
          { type: "emoji", attrs: { shortName: ":tada:", text: "🎉" } },
          text(" "),
          { type: "inlineCard", attrs: { url: "https://example.com/x" } },
        ),
      ],
    };
    expect(adfToText(doc)).toBe("@Jane 🎉 https://example.com/x");
  });

  it("returns an empty string for nothing usable", () => {
    expect(adfToText(null)).toBe("");
    expect(adfToText({ type: "doc", content: [] })).toBe("");
  });
});
