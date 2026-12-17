/**
 * The channel blocks a campaign brief can carry.
 *
 * Taken from the real briefs in docs/source-extracts/brief-examples/, where
 * every touchpoint is a stack of tables and each table's heading names one of
 * these. `email` is structurally just another block: it has more rows than the
 * rest, but it sits in the same list and is keyed the same way.
 *
 * Two departures from the old `CHANNELS` list, both forced by the source:
 *
 *   - `mini_inapp` is gone. It was `{title, body}` — byte-identical in shape to
 *     `push` — and no heading in any of the six files asks for it.
 *   - `slide_up` is its own kind rather than a field inside the modal. The
 *     source SLIDE-UP tables carry their own `CTA URL` row, which a bare
 *     `slideUp: field()` inside `maxiInAppCopy` had nowhere to put.
 */
export const BLOCK_KINDS = [
  "email",
  "push",
  "modal",
  "slide_up",
  "content_card",
  "ucp_banner",
] as const;
export type BlockKind = (typeof BLOCK_KINDS)[number];

/**
 * The heading each block gets when the brief is rendered back out. The source
 * documents write these in caps, and a retention person reading the rendered
 * doc should see the same words they see in the Google Doc today.
 *
 * A block may override this with its own `label` — Early Renewal writes
 * "CONTENT CARD for the whole period" and HeyPolo writes "IN-APP (MODAL)".
 */
export const BLOCK_LABELS: Record<BlockKind, string> = {
  email: "EMAIL",
  push: "PUSH",
  modal: "MODAL",
  slide_up: "SLIDE-UP",
  content_card: "CONTENT CARD",
  ucp_banner: "UCP BANNER",
};
