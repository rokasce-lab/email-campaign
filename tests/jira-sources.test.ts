import { describe, expect, it } from "vitest";
import type { JiraEpic } from "@/lib/jira-epic";
import { assembleSources, PER_SOURCE_CHARS, TOTAL_CHARS, type JiraTask } from "@/lib/jira-sources";

const context = "Context: customers who bought the plan two months ago are offered the upgrade.";
const epic: JiraEpic = {
  key: "RT-1",
  url: "https://x.atlassian.net/browse/RT-1",
  summary: "Duo promo",
  status: { name: "To Do", category: "new" },
  assignee: null,
  labels: [],
  dueDate: null,
  activityEndDate: null,
  description: `${context}\nMain message: 25% off`,
  updated: "",
};
const task = (key: string, summary: string, created: string, over: Partial<JiraTask> = {}): JiraTask => ({
  key,
  url: `https://x.atlassian.net/browse/${key}`,
  summary,
  status: "Done",
  created,
  description: "",
  comments: [],
  ...over,
});

describe("assembling what the extractor reads", () => {
  it("puts the epic first and drops a paragraph a task repeats from an earlier ticket", () => {
    const { sources } = assembleSources(epic, [], [task("RT-2", "Setup flow", "2026-11-01", { description: `${context}\nSender name: The NordVPN team` })]);
    expect(sources.map((s) => [s.key, s.kind])).toEqual([["RT-1", "epic"], ["RT-2", "task"]]);
    expect(sources[0].text).toContain(context);
    expect(sources[1].text).not.toContain("Context:");
    expect(sources[1].text).toContain("Sender name: The NordVPN team");
  });

  it("keeps short lines even when they repeat", () => {
    const { sources } = assembleSources({ ...epic, description: "Yes" }, [], [task("RT-2", "Setup flow", "2026-11-01", { description: "Yes" })]);
    expect(sources[1].text).toContain("Yes");
  });

  it("adds each comment under its date", () => {
    const { sources } = assembleSources(epic, [], [task("RT-2", "Setup flow", "2026-11-01", { comments: [{ created: "2026-11-05T10:00:00.000+0000", text: "Campaign activated\nTA size: 109k" }] })]);
    expect(sources[1].text).toContain("Comment (2026-11-05): Campaign activated\nTA size: 109k");
  });

  it("reads setup, copy and price tasks before the rest, then by created date", () => {
    const { sources } = assembleSources(epic, [], [
      task("RT-2", "Report", "2026-11-01"),
      task("RT-3", "QA", "2026-11-02"),
      task("RT-4", "Prepare email and inapp copy", "2026-11-03"),
      task("RT-5", "Setup flow", "2026-11-04"),
    ]);
    expect(sources.map((s) => s.key)).toEqual(["RT-1", "RT-4", "RT-5", "RT-2", "RT-3"]);
  });

  it("caps one source and records it as truncated", () => {
    const { sources, truncated } = assembleSources(epic, [], [task("RT-2", "Setup", "2026-11-01", { description: "x".repeat(PER_SOURCE_CHARS * 2) })]);
    expect(sources[1].text).toHaveLength(PER_SOURCE_CHARS);
    expect(truncated).toEqual(["RT-2"]);
  });

  it("stops at the total and lists the tasks it skipped", () => {
    const many = Array.from({ length: 12 }, (_, i) => task(`RT-${i + 2}`, "Setup", `2026-11-${String(i + 1).padStart(2, "0")}`, { description: `${i} ${"y".repeat(PER_SOURCE_CHARS)}` }));
    const { sources, skipped } = assembleSources(epic, [], many);
    expect(sources.reduce((n, s) => n + s.text.length, 0)).toBeLessThanOrEqual(TOTAL_CHARS);
    expect(skipped.length).toBeGreaterThan(0);
    expect(sources.length - 1 + skipped.length).toBe(12);
    expect(skipped).toEqual(many.slice(many.length - skipped.length).map((t) => t.key));
  });
});
