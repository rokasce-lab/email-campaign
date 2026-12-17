import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readDealBlock } from "@/server/braze/content-blocks";

/**
 * Step 1's plan lookup against a fake Braze workspace that holds content
 * blocks in memory. No network: fetch is replaced and the key is a test one.
 */
const P23 = fs.readFileSync(path.join(__dirname, "fixtures/catalog_retention_p23.liquid"), "utf8");

let blocks = new Map<string, string>();
let calls: string[] = [];

function fakeFetch(input: string, init?: RequestInit): Promise<Response> {
  const url = new URL(input);
  const call = `${init?.method ?? "GET"} ${url.pathname}`;
  calls.push(call);
  const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));
  if (call === "GET /content_blocks/list")
    return json({ content_blocks: [...blocks.keys()].map((name) => ({ content_block_id: `cb-${name}`, name })) });
  if (call === "GET /content_blocks/info") {
    const name = (url.searchParams.get("content_block_id") ?? "").replace(/^cb-/, "");
    return blocks.has(name) ? json({ name, content: blocks.get(name) }) : json({ message: "not found" }, 404);
  }
  return json({ message: `unexpected ${call}` }, 500);
}

beforeEach(() => {
  vi.stubEnv("BRAZE_API_KEY", "test-key");
  vi.stubEnv("BRAZE_REST_ENDPOINT", "https://rest.iad-07.braze.com");
  vi.stubEnv("BRAZE_WORKSPACE_NAME", "Braze UAT");
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
  calls = [];
  blocks = new Map([
    ["Catalog_retention_p23", P23],
    ["Pricing_API_call_MAIN", "{%- assign currency_symbol = '$' -%}{%- assign api_failed = false -%}"],
    ["Footer_NordVPN", "<p>Footer</p>"],
  ]);
});

describe("looking up the deal block's plans", () => {
  it("offers the plans of the named block, with the variables of the blocks it includes", async () => {
    const out = await readDealBlock(" Catalog_retention_p23 ");
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.workspace).toBe("Braze UAT");
    expect(out.deal.packageId).toBe("retention_p23_GEO_20poff");
    expect(out.deal.plans.map((p) => p.key)).toEqual(["1y_basic", "2y_basic", "1y_complete", "2y_complete"]);
    expect(out.deal.assigned).toContain("currency_symbol");
    expect(calls.every((c) => c.startsWith("GET"))).toBe(true);
  });

  it("says the workspace has no such block", async () => {
    expect(await readDealBlock("Catalog_retention_p99")).toEqual({
      ok: false,
      message: "Braze UAT has no content block named Catalog_retention_p99.",
    });
  });

  it("says a block that sets no variables has no prices", async () => {
    const out = await readDealBlock("Footer_NordVPN");
    expect(out.ok).toBe(false);
    expect(!out.ok && out.message).toContain("sets no Liquid variables");
  });

  it("says Braze isn't connected, without calling it", async () => {
    vi.stubEnv("BRAZE_API_KEY", "");
    const out = await readDealBlock("Catalog_retention_p23");
    expect(out.ok).toBe(false);
    expect(!out.ok && out.message).toMatch(/^Braze isn't connected\..*Type the Braze variables by hand\.$/);
    expect(calls).toEqual([]);
  });

  it("passes on Braze's refusal", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(JSON.stringify({ message: "Invalid API key" }), { status: 401 }))));
    const out = await readDealBlock("Catalog_retention_p23");
    expect(!out.ok && out.message).toBe("Couldn't read Catalog_retention_p23 from Braze UAT: Braze answered HTTP 401: Invalid API key.");
  });

  it("asks for a name before reading anything", async () => {
    expect((await readDealBlock("  ")).ok).toBe(false);
    expect(calls).toEqual([]);
  });
});
