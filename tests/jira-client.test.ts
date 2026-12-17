import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchJiraEpicSources, fetchJiraIssue } from "@/server/jira/client";

type Call = { url: string; method: string };
let calls: Call[];
let answer: (url: string) => Response;

const issue = {
  fields: {
    summary: "26Q4 Call protection promo",
    status: { name: "In Progress", statusCategory: { key: "indeterminate" } },
    assignee: { displayName: "Jane Doe" },
    labels: ["promo"],
    duedate: "2026-12-20",
    customfield_10067: "2026-12-31",
    updated: "2026-12-01T10:00:00.000+0000",
    description: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Goal - trials" }] }] },
  },
};

function env(token: string) {
  vi.stubEnv("JIRA_SITE_URL", "https://team.atlassian.net");
  vi.stubEnv("JIRA_EMAIL", "bot@example.com");
  vi.stubEnv("JIRA_API_TOKEN", token);
  vi.stubEnv("JIRA_PROJECT", "RT");
  vi.stubEnv("JIRA_CLOUD_ID", "");
}

beforeEach(() => {
  calls = [];
  answer = (url) => (url.endsWith("/_edge/tenant_info") ? Response.json({ cloudId: "cloud-1" }) : Response.json(issue));
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? "GET" });
    return answer(url);
  });
  env("ATSTT-secret");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("reading one Jira ticket", () => {
  it("refuses another project before any network call", async () => {
    expect(await fetchJiraIssue("ABC-1")).toEqual({ ok: false, error: "Only RT-… tickets are read." });
    expect(calls).toEqual([]);
  });

  it("refuses text that is not a key before any network call", async () => {
    expect(await fetchJiraIssue("RT-1/../ABC-2")).toMatchObject({ ok: false });
    expect(calls).toEqual([]);
  });

  it("sends a scoped key through the gateway", async () => {
    await fetchJiraIssue("RT-13920");
    expect(calls.map((c) => c.url)).toEqual([
      "https://team.atlassian.net/_edge/tenant_info",
      expect.stringMatching(/^https:\/\/api\.atlassian\.com\/ex\/jira\/cloud-1\/rest\/api\/3\/issue\/RT-13920\?fields=/),
    ]);
  });

  it("sends a classic key to the site", async () => {
    env("ATATT-secret");
    await fetchJiraIssue("rt-13920");
    expect(calls.map((c) => c.url)).toEqual([expect.stringMatching(/^https:\/\/team\.atlassian\.net\/rest\/api\/3\/issue\/RT-13920\?/)]);
  });

  it("only ever uses GET", async () => {
    await fetchJiraIssue("RT-13920");
    expect(new Set(calls.map((c) => c.method))).toEqual(new Set(["GET"]));
  });

  it("reads the fields the panel shows", async () => {
    expect(await fetchJiraIssue("RT-13920")).toEqual({
      ok: true,
      epic: {
        key: "RT-13920",
        url: "https://team.atlassian.net/browse/RT-13920",
        summary: "26Q4 Call protection promo",
        status: { name: "In Progress", category: "indeterminate" },
        assignee: "Jane Doe",
        labels: ["promo"],
        dueDate: "2026-12-20",
        activityEndDate: "2026-12-31",
        description: "Goal - trials",
        updated: "2026-12-01T10:00:00.000+0000",
      },
    });
  });

  it.each([
    [401, "Unauthorized; scope does not match", /read scope/],
    [401, "nope", /rejected the key or the email/],
    [403, "", /no permission/],
    [404, "", /was not found/],
  ])("says plainly what HTTP %i means", async (status, body, message) => {
    answer = (url) => (url.endsWith("/_edge/tenant_info") ? Response.json({ cloudId: "cloud-1" }) : new Response(body, { status }));
    const read = await fetchJiraIssue("RT-1");
    expect(read).toMatchObject({ ok: false, error: expect.stringMatching(message) });
  });

  it("says Jira isn't connected when nothing is set", async () => {
    vi.stubEnv("JIRA_API_TOKEN", "");
    expect(await fetchJiraIssue("RT-1")).toEqual({ ok: false, error: "Jira isn't connected." });
  });
});

const adf = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
const child = (key: string, over: Record<string, unknown> = {}) => ({
  key,
  fields: { summary: `Task ${key}`, status: { name: "Done" }, created: "2026-11-01T09:00:00.000+0000", description: adf(`Body of ${key}`), comment: { comments: [{ created: "2026-11-05T09:00:00.000+0000", body: adf(`Note on ${key}`) }] }, ...over },
});

describe("reading an epic with its tasks", () => {
  const tasksAnswer = (issues: unknown[], extra: object = {}) => (url: string) =>
    url.endsWith("/_edge/tenant_info") ? Response.json({ cloudId: "cloud-1" }) : url.includes("/search/jql") ? Response.json({ issues, ...extra }) : Response.json(issue);

  it("reads children by parent, with descriptions and comments, using GET only", async () => {
    answer = tasksAnswer([child("RT-2")]);
    const read = await fetchJiraEpicSources("RT-1");
    expect(read).toMatchObject({ ok: true, skipped: [], truncated: [] });
    if (!read.ok) throw new Error();
    expect(read.sources.map((s) => s.key)).toEqual(["RT-1", "RT-2"]);
    expect(read.sources[1].text).toContain("Body of RT-2");
    expect(read.sources[1].text).toContain("Comment (2026-11-05): Note on RT-2");
    const search = decodeURIComponent(calls.find((c) => c.url.includes("/search/jql"))!.url);
    expect(search).toContain("parent = RT-1");
    expect(new Set(calls.map((c) => c.method))).toEqual(new Set(["GET"]));
  });

  it("drops a child outside the project", async () => {
    answer = tasksAnswer([child("ABC-9"), child("RT-2")]);
    const read = await fetchJiraEpicSources("RT-1");
    expect(read.ok && read.sources.map((s) => s.key)).toEqual(["RT-1", "RT-2"]);
  });

  it("follows the next page", async () => {
    let page = 0;
    answer = (url) => {
      if (!url.includes("/search/jql")) return tasksAnswer([])(url);
      return page++ === 0 ? Response.json({ issues: [child("RT-2")], nextPageToken: "t1", isLast: false }) : Response.json({ issues: [child("RT-3")], isLast: true });
    };
    const read = await fetchJiraEpicSources("RT-1");
    expect(read.ok && read.sources.map((s) => s.key)).toEqual(["RT-1", "RT-2", "RT-3"]);
  });

  it("refuses another project before any network call", async () => {
    expect(await fetchJiraEpicSources("ABC-1")).toEqual({ ok: false, error: "Only RT-… tickets are read." });
    expect(calls).toEqual([]);
  });

  it("fails when the search is refused", async () => {
    answer = (url) => (url.includes("/search/jql") ? new Response("", { status: 403 }) : tasksAnswer([])(url));
    expect(await fetchJiraEpicSources("RT-1")).toMatchObject({ ok: false, error: expect.stringMatching(/no permission/) });
  });
});
