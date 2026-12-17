import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { EMAIL_ICONS } from "@/lib/email-icons";

const dir = path.join(process.cwd(), "public/email-icons");

describe("the team's icon set", () => {
  it("lists exactly the files that ship", () => {
    const files = fs.readdirSync(dir).map((f) => f.replace(/\.png$/, "")).sort();
    expect(EMAIL_ICONS.map((i) => i.id).sort()).toEqual(files);
  });

  it("holds no product logos or duplicates", () => {
    const ids = EMAIL_ICONS.map((i) => i.id) as string[];
    expect(ids.filter((id) => /logo|^dip$|background-monitoring|incogni-1/.test(id))).toEqual([]);
    expect(new Set(EMAIL_ICONS.map((i) => i.label)).size).toBe(EMAIL_ICONS.length);
  });

  it("names each icon in words", () => {
    const label = (id: string) => EMAIL_ICONS.find((i) => i.id === id)?.label;
    expect(label("icon-wait-for-30-days")).toBe("Wait for 30 days");
    expect(label("email-icon-add-credit-card")).toBe("Add credit card");
    expect(label("icons-ransomware")).toBe("Ransomware");
    expect(label("email-icon-2")).toBe("Step 2");
  });
});
