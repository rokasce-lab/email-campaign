import type { BlockList } from "@/lib/braze-blocks";
import { parseDealBlock, type DealLookup } from "@/lib/deal-block";
import { brazeCall, brazeConfig, brazeError, requireBraze, type BrazeConfig, type BrazeTarget } from "./client";

/**
 * Reads the content block names of the configured Braze workspace, so step 1
 * offers real names, and what the blocks hold, so Output checks them before an
 * upload.
 *
 * Read-only: needs `content_blocks.list` and `content_blocks.info`. Only the
 * names reach the browser.
 */

const PAGE = 1000;
const FRESH_MS = 5 * 60_000;

const cache = new Map<string, { at: number; value: BlockList }>();

/** Every block's id, by name. */
async function fetchIds(c: BrazeConfig): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  for (let offset = 0; ; offset += PAGE) {
    // Braze refuses offset=0, so the first page leaves it out.
    const reply = await brazeCall(c, "GET", "/content_blocks/list", {
      query: offset ? { limit: PAGE, offset } : { limit: PAGE },
    });
    if (reply.status !== 200) throw new Error(brazeError(reply));
    const blocks = (reply.body.content_blocks as Array<{ name?: unknown; content_block_id?: unknown }> | undefined) ?? [];
    for (const b of blocks) if (typeof b.name === "string") ids.set(b.name, typeof b.content_block_id === "string" ? b.content_block_id : "");
    if (blocks.length < PAGE) return ids;
  }
}

export async function readContentBlocks(now = Date.now(), target: BrazeTarget = "uat"): Promise<BlockList> {
  const c = brazeConfig(target);
  if (!c || "error" in c) return c;
  const cached = cache.get(c.workspaceId);
  if (cached && now - cached.at < FRESH_MS) return cached.value;
  let value: BlockList;
  try {
    value = { workspace: c.workspace, names: [...(await fetchIds(c)).keys()].sort((a, b) => a.localeCompare(b)) };
  } catch (e) {
    // Not cached, so the next page load tries again.
    return { error: e instanceof Error ? e.message : String(e) };
  }
  cache.set(c.workspaceId, { at: now, value });
  return value;
}

/**
 * `{{content_blocks.${name}}}`, also with a filter after the name, as the deal
 * blocks write `| id: 'cb1'`, and with Liquid's whitespace control `{{- … -}}`.
 */
const BLOCK_REF = /\{\{-?\s*content_blocks\.\$\{([^}]+)\}(?:\s*\|[^}]*)?\s*-?\}\}/g;

export const blocksIn = (html: string): string[] => [...new Set([...html.matchAll(BLOCK_REF)].map((m) => m[1].trim()))];

/**
 * What the named blocks hold now, and every block they include in turn, read
 * from the workspace (never the cache: an upload checks what Braze will use).
 * Names the workspace lacks come back in `missing`.
 */
export async function readBlockContents(
  c: BrazeConfig,
  names: string[],
): Promise<{ contents: Map<string, string>; missing: string[] } | { error: string }> {
  try {
    const ids = await fetchIds(c);
    const contents = new Map<string, string>();
    const missing: string[] = [];
    const queue = [...new Set(names)];
    for (let name = queue.shift(); name !== undefined; name = queue.shift()) {
      if (contents.has(name) || missing.includes(name)) continue;
      const id = ids.get(name);
      if (id === undefined) {
        missing.push(name);
        continue;
      }
      const reply = await brazeCall(c, "GET", "/content_blocks/info", { query: { content_block_id: id } });
      if (reply.status !== 200) throw new Error(`${name}: ${brazeError(reply)}`);
      const content = typeof reply.body.content === "string" ? reply.body.content : "";
      contents.set(name, content);
      queue.push(...blocksIn(content));
    }
    return { contents, missing };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * The plans step 1 can offer for the deal's content block: the block and the
 * blocks it includes, read from the workspace and parsed. Every way it can't
 * says why in a sentence the form shows as it is.
 */
export async function readDealBlock(name: string, target: BrazeTarget = "uat"): Promise<DealLookup> {
  const block = name.trim();
  if (!block) return { ok: false, message: "Enter the deal's content block name to pick a plan from it." };
  const c = requireBraze(target);
  if ("error" in c) return { ok: false, message: `${c.error} Type the Braze variables by hand.` };
  const read = await readBlockContents(c, [block]);
  if ("error" in read) return { ok: false, message: `Couldn't read ${block} from ${c.workspace}: ${read.error}.` };
  if (read.missing.includes(block)) return { ok: false, message: `${c.workspace} has no content block named ${block}.` };
  const deal = parseDealBlock(block, read.contents);
  if (deal.assigned.length === 0)
    return { ok: false, message: `${block} sets no Liquid variables, so it has no prices to pick. Check the block name.` };
  return { ok: true, workspace: c.workspace, deal };
}

/** For tests: forget the cached list. */
export function clearContentBlockCache(): void {
  cache.clear();
}
