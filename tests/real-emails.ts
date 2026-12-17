import fs from "node:fs";
import path from "node:path";

/** The six real templates from Braze UAT (added by Aiste, 26 Nov 2026), exactly as exported. */
const dir = path.join(process.cwd(), "src/server/templates/source/uat-2026-11-26");
const index = JSON.parse(fs.readFileSync(path.join(dir, "index.json"), "utf8")) as {
  templates: Array<{ file: string; name: string; subject: string }>;
};

export const templates = index.templates.map((t) => ({
  ...t,
  html: fs.readFileSync(path.join(dir, t.file), "utf8"),
}));

export const byName = (prefix: string) => templates.find((t) => t.name.startsWith(prefix))!;
