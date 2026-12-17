import { createHash } from "node:crypto";
import type { RuleOrigin } from "@/lib/rules/team-rules";
import { fetchConfluencePage } from "@/server/knowledge/confluence";

/**
 * One page of the team's rules, whichever way it arrived. The extractor reads
 * either form, so switching from exported PDFs to Confluence changes only
 * which function below makes the page.
 */
export type RulePage = {
  title: string;
  origin: RuleOrigin;
  content: { type: "pdf"; data: Buffer } | { type: "html"; html: string };
};

/** Confluence adds the export time to the file name: "RET-Knowledge base (VPN)-011226-111558.pdf". */
const titleOf = (filename: string): string =>
  filename.replace(/\.pdf$/i, "").replace(/-\d{6}-\d{6}$/, "").replace(/^RET-/, "").trim() || filename;

export function pageFromPdf(filename: string, data: Buffer): RulePage {
  return {
    title: titleOf(filename),
    origin: { kind: "pdf", filename, sha256: createHash("sha256").update(data).digest("hex") },
    content: { type: "pdf", data },
  };
}

/** For when the app can reach Confluence: a page id or address, read as the hub reads its pages. */
export async function pageFromConfluence(pasted: string): Promise<RulePage | { error: string }> {
  const page = await fetchConfluencePage(pasted);
  if ("error" in page) return page;
  return {
    title: page.title,
    origin: { kind: "confluence", pageId: page.id, version: page.version },
    content: { type: "html", html: page.html },
  };
}
