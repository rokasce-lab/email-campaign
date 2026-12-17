import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_EXPORT,
  extractShell,
  SHELL_MARKERS,
} from "../scripts/extract-shell";
import { SHELL } from "@/server/templates/shell";

const exportHtml = fs.readFileSync(DEFAULT_EXPORT, "utf8");
const markers = Object.values(SHELL_MARKERS);

describe("the shell is the real export", () => {
  it("is what the extract script produces from the committed export", () => {
    expect(SHELL).toBe(extractShell(exportHtml).shell);
  });

  it("has each marker exactly once", () => {
    for (const marker of markers)
      expect(SHELL.split(marker).length - 1, marker).toBe(1);
  });

  it("is byte-identical to the export everywhere outside the markers", () => {
    const pattern = new RegExp(`(${markers.join("|")})`);
    const segments = SHELL.split(pattern).filter((s) => !markers.includes(s as never));
    expect(exportHtml.startsWith(segments[0])).toBe(true);
    expect(exportHtml.endsWith(segments[segments.length - 1])).toBe(true);
    let at = 0;
    for (const segment of segments) {
      const found = exportHtml.indexOf(segment, at);
      expect(found, segment.slice(0, 60)).toBeGreaterThanOrEqual(at);
      at = found + segment.length;
    }
    const removedLength = Object.values(extractShell(exportHtml).removed).join("").length;
    expect(segments.join("").length + removedLength).toBe(exportHtml.length);
    expect(exportHtml).toContain("\r\n");
    expect(SHELL).toContain("\r\n");
  });

  it("replaces only the title, preheader, content and footer reference", () => {
    const { removed } = extractShell(exportHtml);
    expect(removed.title).toBe("");
    expect(removed.badge).toBe("");
    expect(removed.preheader).toBe("");
    expect(removed.content.startsWith('<p class="h2 fwm"')).toBe(true);
    expect(removed.footer).toBe(
      "{{content_blocks.${V-footer-billings-note-v2_LOC}}}",
    );
  });

  it("carries none of the cancellation copy or Liquid", () => {
    for (const leftover of ["Dear customer", "Get the Deal", "DP logic", "{%", "expires_in_days", "link_currency"])
      expect(SHELL, leftover).not.toContain(leftover);
  });
});
