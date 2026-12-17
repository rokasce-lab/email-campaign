/**
 * Builds the demo campaigns the way the team would: each step is a server
 * action called as the person who takes it, so the sign-offs, guardrails,
 * renders and history are the ones the app writes. Run through
 * `src/server/db/seed-demo.ts`, which supplies the request context.
 */
import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { db } from "@/server/db";
import { campaigns, users, workstreams } from "@/server/db/schema";
import { hashPassword, signIn, signOut } from "@/server/auth";
import { createCampaign, moveCampaign, saveDetails, saveVisuals } from "@/server/actions/campaigns";
import { itemsForCampaign, saveCopyVersion, setItemStatuses } from "@/server/actions/copy";
import { addComment } from "@/server/actions/comments";
import {
  approveAsset,
  assetsForCampaign,
  createAssetSlot,
  pickLibraryIcon,
  uploadAssetVersion,
  uploadReferenceImage,
} from "@/server/actions/assets";
import { assembleCampaign } from "@/server/actions/render";
import { decodeVariantKey } from "@/lib/schemas/variant-key";
import { blankPayload } from "@/lib/schemas/blank";
import { STATE_LABELS } from "@/server/workflow/states";
import { DEMO_CAMPAIGNS, WALKTHROUGH, emailPayload, type DemoCampaign } from "./campaigns";

const PASSWORD = "[REDACTED]";

const DEMO_USERS = {
  retention: ["retention@nordsec.com", "Rita Retention"],
  copywriter: ["copy@nordsec.com", "Cai Copywriter"],
  designer: ["design@nordsec.com", "Dana Designer"],
  developer: ["dev@nordsec.com", "Devi Developer"],
} as const;
type DemoRole = keyof typeof DEMO_USERS;

const log = (line: string) => console.log(`[demo] ${line}`);

/** Users have no action a script can call: creating one takes an admin's session. */
async function ensureUsers(): Promise<void> {
  for (const [role, [email, name]] of Object.entries(DEMO_USERS)) {
    const found = await db.query.users.findFirst({ where: eq(users.email, email) });
    if (found) continue;
    await db.insert(users).values({
      email,
      name,
      role: role as DemoRole,
      passwordHash: await hashPassword(PASSWORD),
    });
    log(`user created: ${email} (${role})`);
  }
}

async function actAs(role: DemoRole): Promise<void> {
  await signOut();
  const [email] = DEMO_USERS[role];
  if (!(await signIn(email, PASSWORD)))
    throw new Error(`${email} cannot sign in with ${PASSWORD}. Reset its password or remove the user, then rerun.`);
}

const pngFile = (bytes: Buffer, name: string) =>
  new File([new Uint8Array(bytes)], name, { type: "image/png" });

/** A placeholder reference: a gradient in the brief's colours with its note written on it. */
async function referenceImage(ref: DemoCampaign["references"][number]): Promise<File> {
  const [from, to] = ref.colors;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="450">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/>
    </linearGradient></defs>
    <rect width="800" height="450" fill="url(#g)"/>
    <text x="40" y="410" font-family="sans-serif" font-size="28" fill="#ffffff">${ref.note}</text>
  </svg>`;
  return pngFile(await sharp(Buffer.from(svg)).png().toBuffer(), "reference-mood.png");
}

/** The shipped call-protection hero, cut to the team's 1200×675 by scripts/crop-demo-hero.ts. */
async function heroImage(): Promise<File> {
  return pngFile(
    fs.readFileSync(path.join(process.cwd(), "src/server/db/demo/hero-braze-call-protection-26Q1-1200x675.png")),
    "hero.png",
  );
}

/** Step 1 saved as the requester, nothing signed off yet. */
async function withDetails(demo: Pick<DemoCampaign, "details" | "quarterTag" | "translationWrapper">, workstreamId: string): Promise<string> {
  await actAs("retention");
  const form = new FormData();
  form.set("name", demo.details.campaignName);
  form.set("workstreamId", workstreamId);
  form.set("quarterTag", demo.quarterTag);
  const created = await createCampaign(form);
  if (!created.ok) throw new Error(created.error);

  const details = await saveDetails(created.id, demo.details, demo.translationWrapper);
  if (details.status !== "saved" || details.gaps.length > 0)
    throw new Error(`Details incomplete: ${details.status === "saved" ? details.gaps.map((g) => g.message).join(" ") : "copy would be removed"}`);
  return created.id;
}

/** Steps 1 to 3: details signed off, visuals filled in, copy at the copywriter. */
async function toCopywriter(demo: DemoCampaign, workstreamId: string): Promise<string> {
  const id = await withDetails(demo, workstreamId);
  await moveCampaign(id, "VISUALS", "Deal checked against the pricing sheet.");

  const references: string[] = [];
  for (const ref of demo.references) {
    const upload = new FormData();
    upload.set("campaignId", id);
    upload.set("note", ref.note);
    upload.set("file", await referenceImage(ref));
    references.push((await uploadReferenceImage(upload)).id);
  }
  // A ticked channel with nothing to describe (push, the banner) still has its place in step 2.
  const others = Object.fromEntries(
    (demo.details.channels ?? []).filter((c) => c !== "email").map((c) => [c, demo.otherVisuals?.[c as keyof typeof demo.otherVisuals] ?? {}]),
  );
  const visuals = await saveVisuals(id, {
    visuals: { email: { ...demo.emailVisual, references }, ...others },
  });
  if (visuals.gaps.length > 0)
    throw new Error(`Visuals incomplete: ${visuals.gaps.map((g) => g.message).join(" ")}`);
  await moveCampaign(id, "PREVIEW");
  await moveCampaign(id, "COPY_REVIEW");

  await actAs("copywriter");
  // The priced email is saved last, so the app messages that start from the
  // email start from the one with the offer in it.
  const isDp = (key: string) => decodeVariantKey(key).pricing === "dp";
  const emails = (await itemsForCampaign(id))
    .filter((i) => i.channel === "email")
    .sort((a, b) => Number(isDp(b.variantKey)) - Number(isDp(a.variantKey)));
  for (const item of emails) {
    const send = demo.copy[item.touchpointKey];
    const text = isDp(item.variantKey) ? send?.dp : send?.main;
    if (!text) throw new Error(`No demo copy for ${item.touchpointKey} ${item.variantKey}`);
    const saved = await saveCopyVersion({
      contentItemId: item.id,
      payload: emailPayload(text),
      changeSummary: "First draft",
    });
    if (saved.blocking > 0)
      throw new Error(
        `Guardrails block ${item.touchpointKey} ${item.variantKey}: ${saved.findings
          .filter((f) => f.level === "fail")
          .map((f) => f.detail)
          .join(" ")}`,
      );
  }

  // What the email cannot supply, written by hand as the copywriter would.
  for (const item of (await itemsForCampaign(id)).filter((i) => i.channel !== "email")) {
    const line = demo.appBodies?.[item.touchpointKey];
    if (!line) continue;
    const blank = blankPayload("slide_up");
    if (blank.channel !== "slide_up") continue;
    const field = { ...blank.body, text: line };
    const payload = structuredClone(item.version?.payload ?? blankPayload(item.channel));
    if (payload.channel === "slide_up") payload.body = field;
    else if (payload.channel === "modal" || payload.channel === "content_card") payload.bodyParagraphs = [field];
    else continue;
    const saved = await saveCopyVersion({ contentItemId: item.id, payload, changeSummary: "Body written" });
    if (saved.blocking > 0) throw new Error(`Guardrails block ${item.touchpointKey} ${item.channel}`);
  }
  return id;
}

/** Steps 4 and 5: the copywriter approves and signs off, the hero is approved, the emails are assembled. */
async function toOutput(id: string, finish: Extract<DemoCampaign["finish"], { at: "OUTPUT" }>): Promise<string> {
  const items = await itemsForCampaign(id);
  await setItemStatuses(items.map((i) => i.id), "approved");
  await moveCampaign(id, "OUTPUT", finish.copySignOff);

  await actAs("designer");
  if (finish.hero) {
    await createAssetSlot(id, "hero", "Hero image");
    const hero = (await assetsForCampaign(id)).find((a) => a.kind === "hero")!;
    const upload = new FormData();
    upload.set("assetId", hero.id);
    upload.set("altText", finish.hero.alt);
    upload.set("file", await heroImage());
    await uploadAssetVersion(upload);
    await approveAsset(hero.id);
  }
  // Slots are created in bullet order, which is the order the email pairs them in.
  for (const [i, icon] of (finish.icons ?? []).entries()) {
    await createAssetSlot(id, "icon", `Bullet icon ${i + 1}`);
    const slot = (await assetsForCampaign(id)).filter((a) => a.kind === "icon")[i]!;
    await pickLibraryIcon(slot.id, icon);
  }

  await actAs("developer");
  const { rendered, failed } = await assembleCampaign(id);
  if (failed > 0) throw new Error(`${failed} email(s) failed validation on assembly`);
  return `${rendered} email(s) assembled, export ready`;
}

/** The requester asks for one change on the draft, which leaves the copywriter something to answer. */
async function requestChange(
  id: string,
  finish: Extract<DemoCampaign["finish"], { at: "COPY_REVIEW" }>,
): Promise<string> {
  await actAs("retention");
  const item = (await itemsForCampaign(id)).find((i) => i.touchpointKey === finish.comment.send);
  if (!item?.currentVersionId) throw new Error(`No draft on send ${finish.comment.send}`);
  await addComment({
    campaignId: id,
    targetType: "content_version",
    targetId: item.currentVersionId,
    fieldPath: finish.comment.fieldPath,
    body: finish.comment.body,
  });
  return "draft copy waiting on the copywriter, one open comment";
}

export async function seedDemo(): Promise<void> {
  const ws = await db.query.workstreams.findFirst({
    where: eq(workstreams.slug, "nordvpn-retention"),
  });
  if (!ws) throw new Error("Run `npm run seed:admin` first");
  await ensureUsers();

  try {
    for (const demo of DEMO_CAMPAIGNS) {
      const name = demo.details.campaignName;
      const existing = await db.query.campaigns.findFirst({ where: eq(campaigns.name, name) });
      if (existing) {
        log(`${name} already exists, at ${STATE_LABELS[existing.status]}; left as it is`);
        continue;
      }
      const id = await toCopywriter(demo, ws.id);
      const outcome =
        demo.finish.at === "OUTPUT"
          ? await toOutput(id, demo.finish)
          : await requestChange(id, demo.finish);
      const at = (await db.query.campaigns.findFirst({ where: eq(campaigns.id, id) }))!.status;
      log(`${name} at ${STATE_LABELS[at]}: ${outcome}`);
    }

    const name = WALKTHROUGH.details.campaignName;
    const existing = await db.query.campaigns.findFirst({ where: eq(campaigns.name, name) });
    if (existing) log(`${name} already exists, at ${STATE_LABELS[existing.status]}; left as it is`);
    else {
      await withDetails(WALKTHROUGH, ws.id);
      log(`${name} at ${STATE_LABELS.DETAILS}: details filled in, ready for you to sign off and take through every step`);
    }
  } finally {
    await signOut();
  }
  log(`sign in as ${Object.values(DEMO_USERS).map(([email]) => email).join(", ")} (password ${PASSWORD})`);
}
