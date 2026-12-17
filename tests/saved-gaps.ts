import type { SaveDetailsResult } from "@/server/actions/campaigns";

/** The gaps of a details save that is expected to save, not to ask to remove copy. */
export function savedGaps(result: SaveDetailsResult) {
  if (result.status !== "saved") throw new Error(`Expected a save, got a request to remove ${result.items.map((i) => i.label).join(", ")}`);
  return result.gaps;
}
