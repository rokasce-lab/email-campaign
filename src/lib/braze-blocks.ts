/**
 * The content blocks of the Braze workspace the app is connected to, as the
 * form sees them: names only. `null` means no workspace is configured, and
 * the block fields stay free text.
 */
export type BlockList = { workspace: string; names: string[] } | { error: string } | null;

export type BlockStatus = { tone: "ok" | "warn" | "muted"; message: string };

/** What to say under a block field. Nothing while the field is empty. */
export function blockStatus(value: string, blocks: BlockList): BlockStatus | null {
  const name = value.trim();
  if (!blocks) return null;
  if ("error" in blocks) {
    return { tone: "muted", message: `Couldn’t read the Braze block list: ${blocks.error}` };
  }
  if (!name) return null;
  return blocks.names.includes(name)
    ? { tone: "ok", message: `In ${blocks.workspace}.` }
    : {
        tone: "warn",
        message: `Not in ${blocks.workspace}, so Braze will refuse the email there. Pick a name from the list, or ask a Braze admin to add the block.`,
      };
}
