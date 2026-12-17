"use client";

import { Alert } from "@aurora-reactkit/components/alert";
import { Note } from "@/components/note";
import { SelectField } from "@/components/select-field";
import { Button } from "@aurora-reactkit/components/button";
import { Input } from "@aurora-reactkit/components/input";
import { useState, useTransition } from "react";
import {
  approveSuggestedIcons,
  createAssetSlot,
  prepareVisuals,
  type ImageAiStatus,
  type PrepareVisualsOutcome,
} from "@/server/actions/assets";
import { errorMessage } from "@/lib/error-message";
import { useAction } from "@/components/use-action";
import { acceptedSizesText, addableKinds, ASSET_KIND_LABELS, SPECS } from "@/lib/schemas/asset-specs";
import type { AssetKind, AssetSpec } from "@/lib/schemas/types";
import { BriefReferences } from "@/components/brief-references";
import type { AssetRow } from "@/components/visuals-assets";
import { AssetCard } from "@/components/visuals-asset-card";
import type { CommentView } from "@/server/actions/comments";
import { appImageChannelOf, type AppImageChannel, type AppImageSlot } from "@/lib/spec/app-images";

/** What a modal's or content card's image is generated from: that message's own Step 2 section. */
export type AppImageBrief = { section: string; requirement: string; description: string; references: AssetRow[] };

const KIND_NOTES: Partial<Record<AssetKind, string>> = {
  other: " (exported, not placed in the email)",
};

export function VisualsPanel({
  campaignId,
  assets: allAssets,
  references,
  needsHero,
  heroSpec,
  needsSpot,
  takesIcons,
  iconsNeeded,
  iconBullets,
  publicBaseUrl,
  canEdit,
  canApprove,
  canUploadReference,
  visualDirection,
  imageAi,
  step2 = null,
  appSlots = [],
  appBriefs = {},
  comments,
  canComment,
}: {
  /** The modal and content card images the spec asks for. */
  appSlots?: AppImageSlot[];
  appBriefs?: Partial<Record<AppImageChannel, AppImageBrief>>;
  /** Every comment on the campaign's images; each card takes its own. */
  comments: CommentView[];
  /** Comment on an image and resolve or reopen one (everyone but the developer). */
  canComment: boolean;
  campaignId: string;
  /** Every image slot, the brief's references aside: the email's and the app messages'. */
  assets: AssetRow[];
  /** Reference images: context for the designer and the model, never assembled. */
  references: AssetRow[];
  needsHero: boolean;
  heroSpec: AssetSpec;
  /** The chosen template puts a spot image beside the opening. */
  needsSpot: boolean;
  /** The chosen template puts a team icon beside every bullet. */
  takesIcons: boolean;
  publicBaseUrl: string;
  /** Upload, add slots, record URLs (designer, retention, developer, admin). */
  canEdit: boolean;
  /** Approve, generate, restore, remove (designer, retention, admin). */
  canApprove: boolean;
  /** Add or remove reference images (retention, designer, copywriter, admin). */
  canUploadReference: boolean;
  /** How many icons the chosen template pairs with the approved bullets. */
  iconsNeeded: number;
  /** Each bullet's lead, in order, so an icon slot can say which bullet it goes beside. */
  iconBullets: string[];
  visualDirection: string;
  /** Whether a model (or the placeholder) can fill a slot, and why not. */
  imageAi: ImageAiStatus;
  /** Set for a campaign with the step 2 form, which owns the direction and the references. */
  step2?: { section: string; requirement: string } | null;
}) {
  const { pending, error, setError, run } = useAction();
  const assets = allAssets.filter((a) => !appImageChannelOf(a.kind));
  const appAssets = allAssets.filter((a) => appImageChannelOf(a.kind));
  const missingApp = appSlots.filter((s) => !appAssets.some((a) => a.kind === s.kind));
  const hasHero = assets.some((a) => a.kind === "hero");
  const hasSpot = assets.some((a) => a.kind === "spot");
  const iconCount = assets.filter((a) => a.kind === "icon").length;
  const missingIcons = Math.max(0, iconsNeeded - iconCount);
  /** The template places no image, and no slot was made before it changed. */
  const templateHasNoImages = assets.length === 0 && !needsHero && !needsSpot && !takesIcons;
  const [prepared, setPrepared] = useState<PrepareVisualsOutcome | null>(null);
  // Remounts the cards after a prepare, so a card already on the page picks up the draft it queued.
  const [round, setRound] = useState(0);
  const suggested = assets.filter(
    (a) => a.kind === "icon" && a.status === "in_review" && a.version?.source === "library_reuse",
  );

  return (
    <div className="space-y-4">
      {!step2 && (
        <section className="card space-y-3 p-5">
          <div>
            <h2 className="bodyMdBold">Visual direction and references</h2>
            <p className="bodyXs text-tertiary">
              What the requester asked the visual to show, and the images to take the mood from.
              Both feed <strong>Generate with AI</strong> on each slot below; the direction text
              itself is edited in Campaign details.
            </p>
          </div>
          {visualDirection ? (
            <p className="bodySm whitespace-pre-wrap">{visualDirection}</p>
          ) : (
            <p className="bodySm text-tertiary">No visual direction on the brief yet.</p>
          )}
          <BriefReferences
            campaignId={campaignId}
            canUpload={canUploadReference}
            references={references.map((r) => ({
              id: r.id,
              label: r.label,
              versionId: r.version?.id ?? null,
              filename: r.version?.filename ?? null,
              bytes: r.version?.bytes ?? null,
            }))}
          />
        </section>
      )}

      {/* With step 2, its Email section already says the template takes no visual. */}
      {templateHasNoImages && !step2 && (
        <p className="card p-6 bodySm text-tertiary">
          The chosen template has no image or icons, so there is nothing to upload.
        </p>
      )}

      {!templateHasNoImages && (
        <>
          {step2 && <h2 className="pt-2 bodyMdBold">Email images</h2>}
          <p className="bodyXs text-tertiary">
            Where each image lands is decided by the template, not the slot: the approved hero
            fills the hero position in every email of this campaign, and bullet icon N sits beside
            bullet N, in the order the slots were created. An icon not approved yet keeps its place,
            and the email cannot be assembled until it is.
          </p>
        </>
      )}

      {canEdit && canApprove && (!templateHasNoImages || appSlots.length > 0) && (
        <div className="card space-y-2 p-4">
          <div className="flex flex-wrap items-center gap-3">
            <Button loading={pending} startLoader
              type="button"
              variant="accent" size="sm"
              disabled={pending}
              onClick={() => {
                setPrepared(null);
                run(async () => {
                  setPrepared(await prepareVisuals(campaignId));
                  setRound((r) => r + 1);
                });
              }}
            >
              {pending ? "Preparing…" : "Prepare visuals"}
            </Button>
            <p className="min-w-60 flex-1 bodyXs text-tertiary">
              Creates the slots the template and the app messages need, drafts each empty image with
              AI from Campaign details and suggests a team icon for each bullet. It only fills what is empty: nothing
              uploaded, generated or approved is replaced.
            </p>
          </div>
          {prepared && (
            <div className="bodySm" role="status">
              <p>{prepared.summary}</p>
              {prepared.failed.length > 0 && (
                <ul className="mt-1 list-disc pl-5 bodyXs text-critical">
                  {prepared.failed.map((f) => (
                    <li key={f.slot}>
                      {f.slot}: {f.error}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}

      {takesIcons && iconsNeeded === 0 && (
        <p className="card p-4 bodySm text-tertiary">
          This template puts a team icon beside every bullet. The copy has no bullets yet, so the
          icons come once it does{canEdit && canApprove ? ": press Prepare visuals then to get one suggested per bullet" : ""}.
        </p>
      )}

      {canApprove && suggested.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-sm border border-accent bg-accent-subtle p-4">
          <p className="min-w-60 flex-1 bodySm">
            {suggested.length} suggested icon{suggested.length === 1 ? " is" : "s are"} waiting for
            you. Check each beside its bullet below, change any that is wrong, then approve.
          </p>
          <Button
            type="button"
            variant="accent" size="sm"
            disabled={pending}
            onClick={() =>
              run(async () => {
                const { heldByComments } = await approveSuggestedIcons(campaignId);
                if (heldByComments > 0)
                  setError(
                    `${heldByComments} icon${heldByComments === 1 ? " has" : "s have"} an open comment, so ${heldByComments === 1 ? "it stays" : "they stay"} waiting.`,
                  );
              })
            }
          >
            Approve {suggested.length === 1 ? "it" : `all ${suggested.length}`}
          </Button>
        </div>
      )}

      {needsHero && !hasHero && (
        <Alert
          variant="warning"
          role="status"
          className="md:flex-col [&>button]:mb-4 [&>button]:ml-13 [&>button]:mt-0 [&>button]:self-start"
          description={
            <>
              The chosen template has a hero slot, so this campaign needs a hero image
              ({acceptedSizesText(heroSpec)}) before it can be assembled.
            </>
          }
        >
          {canEdit && (
            <Button
              type="button"
              variant="accent" size="sm" className="mt-3"
              disabled={pending}
              onClick={() =>
                run(async () => {
                  await createAssetSlot(campaignId, "hero", "Hero image");
                })
              }
            >
              Create the hero slot
            </Button>
          )}
        </Alert>
      )}

      {needsSpot && !hasSpot && (
        <Alert
          variant="warning"
          role="status"
          className="md:flex-col [&>button]:mb-4 [&>button]:ml-13 [&>button]:mt-0 [&>button]:self-start"
          description={
            <>
              The chosen template puts a spot image beside the opening, so this campaign needs one
              ({ASSET_KIND_LABELS.spot}) before it can be assembled.
            </>
          }
        >
          {canEdit && (
            <Button
              type="button"
              variant="accent" size="sm" className="mt-3"
              disabled={pending}
              onClick={() =>
                run(async () => {
                  await createAssetSlot(campaignId, "spot", "Spot image");
                })
              }
            >
              Create the spot slot
            </Button>
          )}
        </Alert>
      )}

      {missingIcons > 0 && (
        <Alert
          variant="warning"
          role="status"
          className="md:flex-col [&>button]:mb-4 [&>button]:ml-13 [&>button]:mt-0 [&>button]:self-start"
          description={
            <>
              This template puts an icon beside every bullet. The copy has {iconsNeeded} bullet
              {iconsNeeded === 1 ? "" : "s"} and {iconCount} icon slot{iconCount === 1 ? "" : "s"} exist, so{" "}
              {missingIcons} more {missingIcons === 1 ? "is" : "are"} needed. You pick each one from the
              team&apos;s icon set.
            </>
          }
        >
          {canEdit && (
            <Button
              type="button"
              variant="accent" size="sm" className="mt-3"
              disabled={pending}
              onClick={() =>
                run(async () => {
                  for (let i = 0; i < missingIcons; i++)
                    await createAssetSlot(
                      campaignId,
                      "icon",
                      `Bullet icon ${iconCount + i + 1}`,
                    );
                })
              }
            >
              Create {missingIcons} icon slot{missingIcons === 1 ? "" : "s"}
            </Button>
          )}
        </Alert>
      )}

      {!publicBaseUrl && assets.length + appAssets.length > 0 && (
        <Note tone="warning">
          No public asset host is configured. Images are stored and versioned here, but
          production emails need them on the open internet: download each approved file,
          upload it to the Braze media library, and paste the returned URL in the “Braze URL” box on its image card, under the picture.
          Otherwise the export ships a manifest telling the developer to do it.
        </Note>
      )}

      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-2">
        {assets.map((asset) => (
          <AssetCard
            key={`${asset.id}:${round}`}
            asset={asset}
            bullet={asset.kind === "icon" ? (iconBullets[assets.filter((a) => a.kind === "icon").indexOf(asset)] ?? null) : null}
            campaignId={campaignId}
            comments={comments.filter((c) => c.assetId === asset.id)}
            canComment={canComment}
            canEdit={canEdit}
            canApprove={canApprove}
            onError={setError}
            imageAi={imageAi}
            references={references}
            visualDirection={visualDirection}
            step2={step2}
            publicHost={Boolean(publicBaseUrl)}
          />
        ))}
      </div>

      {(appSlots.length > 0 || appAssets.length > 0) && (
        <>
          <h2 className="pt-2 bodyMdBold">Modal and content card images</h2>
          <p className="bodyXs text-tertiary">
            One image per message whose visual is Standard or Image only, at the size the team&apos;s
            notification guide gives. Download the approved file and set it on the message in Braze;
            it also comes in the export.
          </p>
        </>
      )}

      {missingApp.map((slot) => (
        <Alert key={slot.kind} variant="warning" role="status" className="md:flex-col [&>button]:mb-4 [&>button]:ml-13 [&>button]:mt-0 [&>button]:self-start"
          description={`The ${slot.label.toLowerCase()} needs an image (${acceptedSizesText(SPECS[slot.kind])}).`}
        >
          {canEdit && (
            <Button
              type="button"
              variant="accent" size="sm" className="mt-3"
              disabled={pending}
              onClick={() => run(() => createAssetSlot(campaignId, slot.kind, slot.label))}
            >
              Create the slot
            </Button>
          )}
        </Alert>
      ))}

      {appAssets.length > 0 && (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-2">
          {appAssets.map((asset) => {
            const brief = appBriefs[appImageChannelOf(asset.kind)!];
            return (
              <AssetCard
                key={`${asset.id}:${round}`}
                asset={asset}
                campaignId={campaignId}
                comments={comments.filter((c) => c.assetId === asset.id)}
                canComment={canComment}
                canEdit={canEdit}
                canApprove={canApprove}
                onError={setError}
                imageAi={imageAi}
                references={brief?.references ?? []}
                visualDirection={brief?.description ?? ""}
                step2={brief ? { section: brief.section, requirement: brief.requirement } : null}
                publicHost={Boolean(publicBaseUrl)}
              />
            );
          })}
        </div>
      )}

      {canEdit && !templateHasNoImages && (
        <AddSlot
          campaignId={campaignId}
          kinds={addableKinds({ needsHero, needsSpot, takesIcons }, assets.map((a) => a.kind))}
          onError={setError}
        />
      )}

      {error && (
        <Note role="alert" tone="critical">
          {error}
        </Note>
      )}
    </div>
  );
}

function AddSlot({
  campaignId,
  kinds,
  onError,
}: {
  campaignId: string;
  kinds: AssetKind[];
  onError: (m: string | null) => void;
}) {
  const [picked, setKind] = useState<AssetKind>(kinds[0]);
  const kind = kinds.includes(picked) ? picked : kinds[0];
  const [label, setLabel] = useState("");
  const [pending, start] = useTransition();

  return (
    <div className="card flex flex-wrap items-end gap-3 p-4">
      <div className="space-y-1">
        <label className="label">Add an image slot</label>
        <SelectField
          value={kind}
          onChange={(value) => setKind(value as AssetKind)}
          options={kinds.map((k) => ({ value: k, label: `${ASSET_KIND_LABELS[k]}${KIND_NOTES[k] ?? ""}` }))}
        />
      </div>
      <div className="min-w-48 flex-1 space-y-1">
        <label className="label">Label</label>
        <Input size="sm" value={label} onChange={(e) => setLabel(e.target.value)} placeholder={ASSET_KIND_LABELS[kind].split(" (")[0]} />
      </div>
      <Button type="button" variant="neutral" appearance="outline" size="sm" disabled={pending || !label.trim()}
        title={label.trim() ? undefined : "Give the slot a label first"}
        onClick={() =>
          start(async () => {
            onError(null);
            try {
              await createAssetSlot(campaignId, kind, label.trim());
              setLabel("");
            } catch (e) {
              onError(errorMessage(e));
            }
          })
        }>
        Add
      </Button>
    </div>
  );
}
