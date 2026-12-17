import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { confluenceConfig, fetchConfluencePage } from "@/server/knowledge/confluence";

/** Confluence answers from a small tree: 100 is the knowledge base, 200 sits under it, 900 is elsewhere. */
const PARENT: Record<string, string> = { "100": "1", "200": "100", "300": "200", "900": "50", "50": "1" };

let asked: string[];

beforeEach(() => {
  asked = [];
  vi.stubEnv("CONFLUENCE_BASE_URL", "https://team.atlassian.net");
  vi.stubEnv("CONFLUENCE_EMAIL", "bot@example.com");
  vi.stubEnv("CONFLUENCE_API_TOKEN", "token");
  vi.stubEnv("CONFLUENCE_ROOT_PAGE", "https://team.atlassian.net/wiki/spaces/RET/pages/100/Knowledge+base");
  vi.stubGlobal("fetch", async (url: string) => {
    const route = url.replace("https://team.atlassian.net/wiki/api/v2/", "");
    asked.push(route);
    const bare = route.match(/^pages\/(\d+)$/);
    if (bare) return Response.json({ id: bare[1], parentId: PARENT[bare[1]] ?? null, parentType: PARENT[bare[1]] ? "page" : null });
    const page = route.match(/^pages\/(\d+)\?/)![1];
    return Response.json({ title: `Page ${page}`, version: { number: 3 }, body: { storage: { value: `<p>${page}</p>` } } });
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("reading only the knowledge base", () => {
  it("reads the knowledge base page itself", async () => {
    expect(await fetchConfluencePage("100")).toMatchObject({ id: "100", html: "<p>100</p>" });
  });

  it("reads pages under it, however deep", async () => {
    expect(await fetchConfluencePage("200")).toMatchObject({ id: "200", html: "<p>200</p>" });
    expect(await fetchConfluencePage("https://team.atlassian.net/wiki/spaces/RET/pages/300/Deals")).toMatchObject({ id: "300" });
  });

  it("never asks for the body of a page outside it", async () => {
    expect(await fetchConfluencePage("900")).toEqual({ error: "Page 900 is not under the knowledge base page, so it is not read." });
    expect(asked).toEqual(["pages/900", "pages/50", "pages/1"]);
  });

  it("is not connected until the knowledge base page is set", () => {
    vi.stubEnv("CONFLUENCE_ROOT_PAGE", "");
    expect(confluenceConfig()).toEqual({ error: "Set CONFLUENCE_ROOT_PAGE to the knowledge base page. Only it and the pages under it are read." });
  });
});
