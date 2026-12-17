import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { briefPayload } from "@/lib/schemas/brief";
import { copyDraftPackage } from "@/lib/schemas/copy-draft";
import { resolveDraft } from "@/server/copy/resolve-draft";

/**
 * Real request/response pairs archived from the gateway, replayed through the
 * current pipeline. A gateway that changes shape, or a resolver that stops
 * accepting yesterday's brief, shows up here before it shows up in a campaign.
 */
const ROOT = join(process.cwd(), "test-data/ai");

function pairs(): Array<{ dir: string; request: unknown; response: unknown }> {
  if (!existsSync(ROOT)) return [];
  const out: Array<{ dir: string; request: unknown; response: unknown }> = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
    }
    const req = join(dir, "request.json");
    const res = join(dir, "response.json");
    if (existsSync(req) && existsSync(res))
      out.push({ dir, request: JSON.parse(readFileSync(req, "utf8")), response: JSON.parse(readFileSync(res, "utf8")) });
  };
  walk(ROOT);
  return out;
}

const found = pairs();
const withArchive = found.length ? describe : describe.skip;
if (!found.length) console.warn("\n  ! test-data/ai has no archived runs — the replay did NOT run.\n");

withArchive("archived gateway runs", () => {
  for (const { dir, request, response } of found) {
    it(`${dir.split("/").slice(-2).join("/")}: still parses and resolves`, () => {
      const req = request as { brief: unknown; exemplars: unknown[]; lockedFields: unknown[] };
      const brief = briefPayload.parse(req.brief);
      expect(Array.isArray(req.exemplars)).toBe(true);
      expect(Array.isArray(req.lockedFields)).toBe(true);

      const res = response as { ok: boolean; pkg?: unknown };
      if (!res.ok) return;
      const pkg = copyDraftPackage.parse(res.pkg);
      const out = resolveDraft(brief, pkg);
      expect(out.missing).toEqual([]);
      expect(out.extra).toEqual([]);
      expect(out.byCell.size).toBeGreaterThan(0);
    });
  }
});
