import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_HUB, HUB_SECTIONS, knowledgeHub, type KnowledgeHub } from "@/lib/knowledge/hub";
import { pageIdFrom } from "@/server/knowledge/confluence";
import { pageText, readSection } from "@/server/knowledge/pages";

/**
 * The knowledge hub read from pages the team writes. The example pages that
 * ship with the app are the reference: read back, they are the hub's own
 * examples. Confluence itself is never called: the fetch is handed in.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-knowledge-"));
const env = { ...process.env, DATA_DIR: dir, DATABASE_PATH: path.join(dir, "app.db"), JOB_RUNNER: "off" };
Object.assign(process.env, env);

const tsx = path.join(process.cwd(), "node_modules/tsx/dist/cli.mjs");
const example = (name: string) => fs.readFileSync(path.join(process.cwd(), "src/server/knowledge/examples", `${name}.html`), "utf8");

let sync: typeof import("@/server/knowledge/sync");
let store: typeof import("@/server/knowledge/store");

beforeAll(async () => {
  execFileSync(process.execPath, [tsx, "src/server/db/migrate.ts"], { env, encoding: "utf8" });
  sync = await import("@/server/knowledge/sync");
  store = await import("@/server/knowledge/store");
}, 60_000);

beforeEach(async () => {
  vi.stubEnv("CONFLUENCE_BASE_URL", "");
  vi.stubEnv("CONFLUENCE_EMAIL", "");
  vi.stubEnv("CONFLUENCE_API_TOKEN", "");
  vi.stubEnv("CONFLUENCE_ROOT_PAGE", "");
  await store.clearHub();
});

/** A hub compared by what it says, not by the ids a page's names are turned into. */
const said = (hub: KnowledgeHub) => ({
  deals: hub.deals.map(({ id: _id, ...d }) => d),
  audiences: hub.audiences.map(({ id: _id, ...a }) => a),
  types: hub.types.map(({ id: _id, audienceId, dealId, ...t }) => ({
    ...t,
    audience: hub.audiences.find((a) => a.id === audienceId)?.name,
    deal: hub.deals.find((d) => d.id === dealId)?.name,
  })),
  blocks: hub.blocks,
  angles: hub.angles.map(({ id: _id, ...a }) => a),
});

describe("reading a page", () => {
  it("reads every example page into what the hub ships with", async () => {
    const report = await sync.syncHub(null);
    expect(report.from).toBe("examples");
    expect(report.lines.map((l) => l.outcome)).not.toContain("kept");
    const hub = await store.getHub();
    expect(said(hub)).toEqual(said(DEFAULT_HUB));
    expect(hub.guidance.style).toContain("- Guilt someone who chose to cancel.");
    expect(hub.guidance.visuals).toMatch(/^How our campaign visuals look\n/);
    expect(HUB_SECTIONS.every((s) => hub.sources[s]?.syncedAt && !hub.sources[s]?.error)).toBe(true);
  });

  it("reads a list item once, though Confluence wraps it in a paragraph", () => {
    expect(pageText("<h2>Rules</h2><ul><li><p>One</p></li><li><p>Two</p></li></ul><p>End.</p>")).toBe("Rules\n- One\n- Two\nEnd.");
  });

  it("says what is wrong in the page's own words", () => {
    const read = (section: Parameters<typeof readSection>[0], html: string) => {
      const r = readSection(section, html, DEFAULT_HUB);
      return r.ok ? "ok" : r.error;
    };
    expect(read("deals", "<p>No table here</p>")).toBe("The Deals page has no table.");
    expect(read("deals", example("deals").replace("<th><p>Monthly price</p></th>", "<th><p>Price</p></th>"))).toBe(
      'The Deals page\'s table has no column "Monthly price".',
    );
    expect(read("types", example("types").replace("<td><p>2-year Basic</p></td>", "<td><p>3-year Ultra</p></td>"))).toBe(
      'On the Campaign types page, "Early renewal" names the deal "3-year Ultra", which is not on the Deals page.',
    );
    expect(read("types", example("types").replace("Standard with image", "Fancy"))).toContain('"Early renewal" has email template "Fancy". It can be: Standard with image');
    expect(read("types", example("types").replace("Email, Push message", "Email, Carrier pigeon"))).toContain('has channel "Carrier pigeon"');
    expect(read("blocks", example("blocks").replace("V-footer-general-without-socials_LOC", ""))).toBe("The Content blocks page names no block for: Footer.");
    expect(readSection("blocks", example("blocks"), DEFAULT_HUB)).toEqual({
      ok: true,
      value: { blocks: { five_days: "", three_days: "", footer: "V-footer-general-without-socials_LOC" } },
    });
    expect(read("style", "<p> </p>")).toBe("The Style notes page is empty.");
    const twice = example("audiences").replace("</tbody>", "<tr><td>On Basic, Standard or Plus</td><td>LT</td><td>Again</td></tr></tbody>");
    expect(read("audiences", twice)).toBe('The Audiences page lists "On Basic, Standard or Plus" twice.');
  });

  it("finds the page id in an id or an address", () => {
    expect(pageIdFrom(" 123456 ")).toBe("123456");
    expect(pageIdFrom("https://team.atlassian.net/wiki/spaces/RET/pages/98765/Deal+sheet")).toBe("98765");
    expect(pageIdFrom("https://team.atlassian.net/wiki/pages/viewpage.action?pageId=555")).toBe("555");
    expect(pageIdFrom("the deals page")).toBeNull();
  });
});

describe("keeping a working version", () => {
  const connect = () => {
    vi.stubEnv("CONFLUENCE_BASE_URL", "https://team.atlassian.net/wiki");
    vi.stubEnv("CONFLUENCE_EMAIL", "bot@example.com");
    vi.stubEnv("CONFLUENCE_API_TOKEN", "token");
    vi.stubEnv("CONFLUENCE_ROOT_PAGE", "100");
  };
  const withPages = async (pages: Partial<Record<string, string>>) => {
    const hub = await store.getHub();
    await store.writeHub(
      knowledgeHub.parse({ ...hub, sources: Object.fromEntries(Object.entries(pages).map(([section, page]) => [section, { page }])) }),
      null,
    );
  };

  it("reads only the sections that have a page, and leaves the rest kept by hand", async () => {
    connect();
    await withPages({ deals: "101" });
    const cheaper = example("deals").replace("$3.39", "$2.99");
    const report = await sync.syncHub(null, async (page) => ({ id: page, title: "Deal sheet", version: 7, html: cheaper }));
    expect(report.from).toBe("confluence");
    expect(report.lines.filter((l) => l.outcome !== "skipped").map((l) => [l.section, l.outcome])).toEqual([["deals", "updated"]]);
    const hub = await store.getHub();
    expect(hub.deals[0].priceMonthly).toBe("$2.99");
    expect(hub.sources.deals).toMatchObject({ page: "101", title: "Deal sheet", version: 7, error: null });
    // The types were not read from a page, but still point at the deals that were.
    expect(hub.types.map((t) => hub.deals.find((d) => d.id === t.dealId)?.name)).toEqual(["2-year Basic", "2-year Complete, save deal", "2-year Complete"]);
  });

  it("keeps the last good copy when a page breaks, and says why", async () => {
    connect();
    await withPages({ deals: "101" });
    await sync.syncHub(null, async (page) => ({ id: page, title: "Deal sheet", version: 7, html: example("deals") }));
    const good = await store.getHub();

    const broken = example("deals").replace("<th><p>Total price</p></th>", "<th><p>Sum</p></th>");
    const report = await sync.syncHub(null, async (page) => ({ id: page, title: "Deal sheet", version: 8, html: broken }));
    expect(report.lines.find((l) => l.section === "deals")).toMatchObject({ outcome: "kept", detail: expect.stringContaining('"Total price"') });
    const hub = await store.getHub();
    expect(hub.deals).toEqual(good.deals);
    // Still version 7: the version the hub is actually running on.
    expect(hub.sources.deals).toMatchObject({ version: 7, syncedAt: good.sources.deals!.syncedAt, error: expect.stringContaining('"Total price"') });
  });

  it("keeps the last good copy when Confluence cannot be reached, and recovers when it can", async () => {
    connect();
    await withPages({ audiences: "202" });
    const down = await sync.syncHub(null, async () => ({ error: "Confluence couldn't be reached." }));
    expect(down.lines.find((l) => l.section === "audiences")).toMatchObject({ outcome: "kept", detail: "Confluence couldn't be reached." });
    expect((await store.getHub()).audiences).toEqual(DEFAULT_HUB.audiences);

    await sync.syncHub(null, async (page) => ({ id: page, title: "Audiences", version: 3, html: example("audiences") }));
    expect((await store.getHub()).sources.audiences).toMatchObject({ version: 3, error: null });
  });

  it("says a second read changed nothing", async () => {
    await sync.syncHub(null);
    const again = await sync.syncHub(null);
    expect(new Set(again.lines.map((l) => l.outcome))).toEqual(new Set(["unchanged"]));
  });
});
