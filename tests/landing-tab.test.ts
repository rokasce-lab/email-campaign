import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { landingTab, STEPS } from "@/server/workflow/states";

const pageExists = (tab: string) =>
  fs.existsSync(path.join(process.cwd(), "src/app/campaigns/[id]", tab, "page.tsx"));

describe("the tab a move opens", () => {
  it("opens Visuals after Continue to visuals", () => {
    expect(landingTab("VISUALS")).toBe("visuals");
  });

  it("opens a real page for every step", () => {
    for (const step of STEPS) {
      const tab = landingTab(step);
      expect(tab, step).not.toBeNull();
      expect(pageExists(tab!), `${step} -> ${tab}`).toBe(true);
    }
  });

  it("stays put for moves that do not land on a step", () => {
    for (const move of ["pause", "resume", "DONE", "CANCELLED"] as const) expect(landingTab(move), move).toBeNull();
  });
});
