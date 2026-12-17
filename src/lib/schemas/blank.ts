import { houseSignature } from "./inflate";
import { copyPayload, type CopyPayload } from "./copy";
import type { BlockKind } from "./blocks";

const emptyField = () => ({
  text: "",
  source: "human" as const,
  status: "draft" as const,
  locked: false,
  lastEditedBy: null,
});

/** An empty, schema-valid payload for a block — the starting point for manual entry. */
export function blankPayload(channel: BlockKind, sender?: string): CopyPayload {
  switch (channel) {
    case "email":
      return copyPayload.parse({
        channel: "email",
        subjectOptions: [emptyField()],
        subjectChosen: 0,
        preheader: emptyField(),
        header: emptyField(),
        body: {
          opening: emptyField(),
          paragraphs: [],
          bullets: [],
          offerLine: emptyField(),
          closing: emptyField(),
          // House signature, from the brief template. Locked because it is
          // library text, not something to reword per campaign.
          signature: {
            ...emptyField(),
            text: houseSignature(sender),
            source: "library",
            locked: true,
          },
        },
        cta: { label: emptyField(), urlRef: "url_primary" },
        disclaimerId: null,
        copyOnVisual: emptyField(),
      });
    case "modal":
    case "content_card":
      return copyPayload.parse({
        channel,
        title: emptyField(),
        bodyParagraphs: [],
        bullets: [],
        offerLine: emptyField(),
        extraText: emptyField(),
        cta: { label: emptyField(), urlRef: "url_primary" },
      });
    case "slide_up":
      // Body and CTA URL only — the source SLIDE-UP table has no title row.
      return copyPayload.parse({
        channel: "slide_up",
        body: emptyField(),
        cta: { urlRef: "url_primary" },
      });
    default:
      return copyPayload.parse({
        channel,
        title: emptyField(),
        body: emptyField(),
      });
  }
}
