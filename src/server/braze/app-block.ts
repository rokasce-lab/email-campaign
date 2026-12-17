import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { NO_AXES, variantSlug } from "@/lib/schemas/variant-key";
import { db } from "@/server/db";
import { brazeBlocks, campaigns } from "@/server/db/schema";
import { currentBrief, currentSpec } from "@/server/actions/copy";
import { appMessagesFor, type AppMessageItem } from "@/server/copy/app-messages";
import { envFlag } from "@/server/env";
import { liquidPlanFor, type LiquidPlan } from "@/server/templates/liquid";
import { brazeCall, brazeError, requireBraze, type BrazeTarget } from "./client";

/** Off until the team decides app copy goes to Braze as a content block. */
export const appCopyUploadEnabled = (): boolean => {
  try {
    return envFlag("BRAZE_APP_COPY", false);
  } catch {
    return false;
  }
};

/**
 * Puts a campaign's app-message copy (push, modal, slide-up, content card, UCP
 * banner) into Braze as one content block per campaign and workspace.
 *
 * The block prints nothing. It defines one Liquid variable per field, the way
 * the team's deal block defines the prices, so a Canvas step includes the block
 * and then names the variable:
 *
 *   {{content_blocks.${Cancellation_SaveDeal_app_copy}}}{{cf_main_push_title}}
 *
 * Uploading again updates the same block, so every step that includes it shows
 * the new copy without being touched. The block is read back and compared.
 */

export type AppVariable = {
  name: string;
  send: string;
  channel: string;
  variant: string;
  label: string;
  text: string;
};

export type AppBlockOutcome =
  | { ok: false; message: string }
  | {
      ok: true;
      workspace: string;
      blockName: string;
      action: "created" | "updated" | "unchanged";
      /** Braze returned exactly the content sent. */
      verified: boolean;
      variables: number;
    };

const word = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

/** `cf_<send>_<channel>_<field>`, with the variant last when the send has more than one. */
export function appVariables(items: AppMessageItem[]): AppVariable[] {
  return items.flatMap((item) =>
    item.fields
      .filter((f) => f.text.trim() !== "")
      .map((f) => ({
        name: ["cf", item.touchpointKey, item.block, f.path, item.variantKey === NO_AXES ? "" : variantSlug(item.variantKey)]
          .map(word)
          .filter(Boolean)
          .join("_"),
        send: item.send,
        channel: item.channel,
        variant: item.variant,
        label: f.label,
        text: f.text,
      })),
  );
}

/**
 * One line, with nothing between the tags: a line break here would be printed
 * into every push title that includes the block.
 */
export function appBlockContent(campaignName: string, variables: AppVariable[], plan: LiquidPlan | null = null): string {
  // The deal block defines the price variables, so it has to run before any capture quotes one.
  const quotesAPrice = Boolean(plan?.include) && plan!.prices.some((p) => variables.some((v) => v.text.includes(p.token)));
  return [
    `{% comment %}Content Factory: ${campaignName.replace(/[{}%]/g, "")}. Uploaded from the app, so edits made here are overwritten.{% endcomment %}`,
    ...(quotesAPrice ? [plan!.include] : []),
    ...variables.map((v) => `{% capture ${v.name} %}${v.text}{% endcapture %}`),
  ].join("");
}

/** Braze takes letters, numbers, dashes and underscores in a block name, up to 100 characters. */
export const appBlockName = (campaignName: string): string =>
  `${campaignName.trim().replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 91)}_app_copy`;

export async function appVariablesFor(campaignId: string): Promise<AppVariable[]> {
  const [brief, spec] = await Promise.all([currentBrief(campaignId), currentSpec(campaignId)]);
  return appVariables(await appMessagesFor(campaignId, brief, spec ? liquidPlanFor(spec) : null));
}

export async function uploadAppBlock(campaignId: string, target: BrazeTarget): Promise<AppBlockOutcome> {
  const fail = (message: string): AppBlockOutcome => ({ ok: false, message });
  if (!appCopyUploadEnabled())
    return fail("Uploading app copy to Braze is switched off until the team decides on it. Set BRAZE_APP_COPY to switch it on.");
  const config = requireBraze(target);
  if ("error" in config) return fail(config.error);

  const [campaign, spec, variables] = await Promise.all([
    db.query.campaigns.findFirst({ where: eq(campaigns.id, campaignId) }),
    currentSpec(campaignId),
    appVariablesFor(campaignId),
  ]);
  if (!campaign) return fail("Campaign not found.");
  if (variables.length === 0) return fail("This campaign has no push, in-app, content card or banner copy to upload.");
  const closing = variables.find((v) => /\{%-?\s*endcapture/.test(v.text));
  if (closing) return fail(`${closing.send}, ${closing.channel}, ${closing.label} contains "endcapture", which would cut the block short. Remove it from the copy.`);
  const clash = variables.find((v, i) => variables.findIndex((o) => o.name === v.name) !== i);
  if (clash) return fail(`Two fields would share the variable ${clash.name}. Rename one of the sends in the details.`);

  const campaignName = spec?.details.campaignName.trim() || campaign.name;
  const content = appBlockContent(campaignName, variables, spec ? liquidPlanFor(spec) : null);
  const contentHash = createHash("sha256").update(content).digest("hex");
  const where = and(eq(brazeBlocks.campaignId, campaignId), eq(brazeBlocks.workspace, config.workspaceId));
  const known = await db.query.brazeBlocks.findFirst({ where });
  const done = (blockName: string, action: "created" | "updated" | "unchanged", verified: boolean): AppBlockOutcome => ({
    ok: true,
    workspace: config.workspace,
    blockName,
    action,
    verified,
    variables: variables.length,
  });

  if (known && known.contentHash === contentHash) return done(known.blockName, "unchanged", true);

  // The name is kept once given: Canvas steps include the block by name.
  const blockName = known?.blockName ?? appBlockName(campaignName);
  const reply = known
    ? await brazeCall(config, "POST", "/content_blocks/update", { body: { content_block_id: known.blockId, content } })
    : await brazeCall(config, "POST", "/content_blocks/create", {
        body: {
          name: blockName,
          description: `App-message copy for ${campaignName}, from Content Factory.`.slice(0, 250),
          content,
          state: "active",
        },
      });
  const blockId = known?.blockId ?? (reply.body.content_block_id as string | undefined);
  if (reply.status >= 300 || !blockId) return fail(`${blockName}: ${brazeError(reply)}`);

  const uploadedAt = new Date();
  if (known) await db.update(brazeBlocks).set({ contentHash, uploadedAt }).where(where);
  else await db.insert(brazeBlocks).values({ campaignId, workspace: config.workspaceId, blockId, blockName, contentHash, uploadedAt });

  const back = await brazeCall(config, "GET", "/content_blocks/info", { query: { content_block_id: blockId } });
  return done(blockName, known ? "updated" : "created", back.status === 200 && back.body.content === content);
}
