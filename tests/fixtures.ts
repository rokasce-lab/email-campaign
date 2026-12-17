/**
 * Fixtures taken from the real campaign in
 * docs/source-extracts/copywriter-result-heypolo.txt, so the tests exercise
 * the shapes the tool will actually see rather than invented ones.
 */
import { briefFacts, type BriefFacts } from "@/lib/schemas/brief";
import { copyPayload, type CopyPayload } from "@/lib/schemas/copy";
import { draftEmail, type DraftEmail } from "@/lib/schemas/copy-draft";
import { toWire } from "@/lib/schemas/inflate";

export const heypoloFacts: BriefFacts = briefFacts.parse({
  productName: "HeyPolo",
  priceMonthly: "$0.99/month",
  priceTotal: "$11.88",
  couponCode: "NORDVIP",
  offerWindowDays: [5, 3, 1],
  vatNote: "VAT may apply",
  urls: [
    {
      key: "url_primary",
      url: "https://heypolo.com/campaigns/privacy",
      label: "Co-branded landing page",
    },
  ],
  disclaimerIds: ["disc-3p-tool-first-year-v4"],
  extra: [{ label: "Sister company", value: "Surfshark" }],
});

const f = (text: string, locked = false) => ({
  text,
  source: "human" as const,
  status: "draft" as const,
  locked,
  lastEditedBy: null,
});

export function heypoloEmail(
  overrides: Partial<Record<string, unknown>> = {},
): CopyPayload {
  return copyPayload.parse({
    channel: "email",
    subjectOptions: [f("Family safety with more transparency")],
    subjectChosen: 0,
    preheader: f("The safety app your teenager will actually agree to"),
    header: f("Privacy-focused family safety app: $0.99/month"),
    body: {
      opening: f(
        "You already use NordVPN to keep your digital life private — but you should consider your family's physical safety as well.",
      ),
      paragraphs: [
        f(
          "Most location-sharing apps feel like surveillance — but not HeyPolo. It's a family safety app built on the same privacy-first principle our other products share.",
        ),
        f(
          "No constant tracking. No creepy monitoring. Just the right information at the right time, so everyone feels safe and respected.",
        ),
      ],
      bullets: [
        {
          lead: f("More than location."),
          text: f("Emergency SOS, arrival notifications and low battery alerts."),
        },
        {
          lead: f("Full control."),
          text: f("Share what you want, when you want — on your terms."),
        },
      ],
      offerLine: f(
        "Use the code NORDVIP at checkout and get HeyPolo for just $0.99/month ($11.88 in total, VAT may apply).",
      ),
      closing: f("HeyPolo is a family safety app created by Surfshark."),
      signature: f("Stay safe!\nThe NordVPN team"),
    },
    cta: { label: f("Try HeyPolo"), urlRef: "url_primary" },
    disclaimerId: "disc-3p-tool-first-year-v4",
    copyOnVisual: f("The smarter family safety app"),
    ...overrides,
  });
}

export const HEYPOLO_DISCLAIMER =
  "This price applies to the first year only. Services are subscription based and will automatically renew unless canceled. HeyPolo is a third-party tool. Please review HeyPolo's Terms and Privacy Policy before your purchase.";

/**
 * The same HeyPolo email in WIRE form — bare strings, no provenance, no
 * signature.
 *
 * Projected from `heypoloEmail` through `toWire` rather than written out again,
 * so the two fixtures cannot drift. They did while both were hand-written, and
 * the locked-field tests then failed for a reason that had nothing to do with
 * what they were testing.
 */
export function heypoloDraftEmail(
  overrides: Partial<Record<string, unknown>> = {},
): DraftEmail {
  const stored = heypoloEmail();
  if (stored.channel !== "email") throw new Error("fixture changed");
  return draftEmail.parse({ ...(toWire(stored) as object), ...overrides });
}
