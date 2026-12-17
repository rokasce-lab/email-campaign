import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { blockStatus } from "@/lib/braze-blocks";
import { blocksIn, clearContentBlockCache, readContentBlocks } from "@/server/braze/content-blocks";

const uat = { workspace: "Braze UAT", names: ["TEST_V-footer-general", "V-footer-general"] };

describe("block status under a field", () => {
  it("says nothing when no workspace is connected", () => {
    expect(blockStatus("V-footer-general", null)).toBeNull();
  });

  it("says nothing for an empty field", () => {
    expect(blockStatus("  ", uat)).toBeNull();
  });

  it("confirms a name the workspace has", () => {
    expect(blockStatus(" V-footer-general ", uat)).toEqual({ tone: "ok", message: "In Braze UAT." });
  });

  it("warns about a name the workspace lacks, before Braze refuses it", () => {
    const s = blockStatus("V-footer-billings-note-v2_LOC", uat);
    expect(s?.tone).toBe("warn");
    expect(s?.message).toContain("Not in Braze UAT");
  });

  it("says why when the list could not be read", () => {
    expect(blockStatus("", { error: "Braze answered HTTP 401" })?.message).toContain("HTTP 401");
  });
});

describe("reading the workspace's block names", () => {
  const page = (names: string[]) =>
    new Response(JSON.stringify({ content_blocks: names.map((name) => ({ name })) }), { status: 200 });

  beforeEach(() => {
    clearContentBlockCache();
    vi.stubEnv("BRAZE_API_KEY", "test-key");
    vi.stubEnv("BRAZE_REST_ENDPOINT", "https://rest.fra-02.braze.eu/");
    vi.stubEnv("BRAZE_WORKSPACE_NAME", "Braze UAT");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("is off when no key is configured", async () => {
    vi.stubEnv("BRAZE_API_KEY", "");
    expect(await readContentBlocks()).toBeNull();
  });

  it("refuses an endpoint that is not Braze", async () => {
    vi.stubEnv("BRAZE_REST_ENDPOINT", "https://example.com");
    expect(await readContentBlocks()).toEqual({ error: expect.stringContaining("BRAZE_REST_ENDPOINT") });
  });

  it("reads every page, sorted, sending the key only to Braze", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(page(Array.from({ length: 1000 }, (_, i) => `block_${String(i).padStart(4, "0")}`)))
      .mockResolvedValueOnce(page(["A_first", "Z_last"]));
    vi.stubGlobal("fetch", fetch);

    const blocks = await readContentBlocks();

    expect(blocks && "names" in blocks && blocks.names.length).toBe(1002);
    expect(blocks && "names" in blocks && blocks.names[0]).toBe("A_first");
    expect(blocks && "workspace" in blocks && blocks.workspace).toBe("Braze UAT");
    expect(fetch.mock.calls.map((c) => c[0])).toEqual([
      "https://rest.fra-02.braze.eu/content_blocks/list?limit=1000",
      "https://rest.fra-02.braze.eu/content_blocks/list?limit=1000&offset=1000",
    ]);
    expect(fetch.mock.calls[0][1].headers.authorization).toBe("Bearer test-key");
  });

  it("reuses the list for five minutes", async () => {
    const fetch = vi.fn().mockImplementation(async () => page(["V-footer-general"]));
    vi.stubGlobal("fetch", fetch);

    await readContentBlocks(0);
    await readContentBlocks(4 * 60_000);
    expect(fetch).toHaveBeenCalledTimes(1);
    await readContentBlocks(6 * 60_000);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("reports a refusal and tries again on the next load", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response("{}", { status: 401 }))
      .mockResolvedValueOnce(page(["V-footer-general"]));
    vi.stubGlobal("fetch", fetch);

    expect(await readContentBlocks()).toEqual({ error: "Braze answered HTTP 401" });
    expect(await readContentBlocks()).toEqual({ workspace: "Braze UAT", names: ["V-footer-general"] });
  });
});

describe("finding the blocks an email names", () => {
  it("reads plain, filtered and whitespace-controlled references", () => {
    const html = "{{content_blocks.${A}}} {{- content_blocks.${B} -}} {{-content_blocks.${C} | id: 'cb1'-}}";
    expect(blocksIn(html)).toEqual(["A", "B", "C"]);
  });
});
