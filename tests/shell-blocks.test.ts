import { describe, expect, it } from "vitest";
import { renderShell, SHELL_BLOCKS } from "@/server/templates/blocks";

const opts = { title: "T", preheader: "P", content: "<p>C</p>", footerSnippet: "{{content_blocks.${footer}}}" };

describe("content blocks in the email shell", () => {
  it("are read from the real export", () => {
    expect(SHELL_BLOCKS).toEqual(["V-Asian_Fonts_Pack_LOC"]);
  });

  it("are all kept unless an admin switched one off, and only its line goes", () => {
    const all = renderShell(opts);
    expect(all).toContain("{{content_blocks.${V-Asian_Fonts_Pack_LOC}}}");
    expect(renderShell({ ...opts, omitBlocks: [] })).toBe(all);

    const without = renderShell({ ...opts, omitBlocks: ["V-Asian_Fonts_Pack_LOC"] });
    expect(without).not.toContain("V-Asian_Fonts_Pack_LOC");
    expect(without).toBe(all.replace("        {{content_blocks.${V-Asian_Fonts_Pack_LOC}}}\r\n", ""));
  });
});
