"use client";

import { Badge } from "@aurora-reactkit/components/badge";
import { Note } from "@/components/note";
import { Button } from "@aurora-reactkit/components/button";
import { Input } from "@aurora-reactkit/components/input";
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  approveAsset,
  pickLibraryIcon,
  removeAsset,
  reuseImage,
  setAssetPublicUrl,
  uploadAssetVersion,
  useAssetVersion,
  type ImageAiStatus,
} from "@/server/actions/assets";
import { errorMessage } from "@/lib/error-message";
import { acceptedSizesText, ASSET_KIND_LABELS, sizesText } from "@/lib/schemas/asset-specs";
import type { AssetRow } from "@/components/visuals-assets";
import { GenerateImage } from "@/components/visuals-generate-image";
import { useConfirm } from "@/components/dialog";
import { AssetComments } from "@/components/asset-comments";
import { IconPicker } from "@/components/icon-picker";
import { EMAIL_ICONS } from "@/lib/email-icons";
import { BrazeUrlForm, ReuseImagePicker } from "@/components/visuals-existing-image";
import type { CommentView } from "@/server/actions/comments";
import { appImageChannelOf } from "@/lib/spec/app-images";

const STATUS_LABEL: Record<string, string> = {
  pending: "Nothing uploaded",
  in_review: "Waiting for approval",
  approved: "Approved",
};

const downloadHref = (versionId: string) => `/api/assets/${versionId}?download=1`;

const SOURCE_LABEL: Record<AssetRow["versions"][number]["source"], string> = {
  ai: "AI",
  designer_upload: "upload",
  library_reuse: "reused",
  braze_url: "from Braze",
};

/** An icon slot is filled from the team's set; uploading one of your own stays possible, folded away. */
function UploadOwn({ asIcon, children }: { asIcon: boolean; children: React.ReactNode }) {
  if (!asIcon) return <>{children}</>;
  return (
    <details className="bodyXs">
      <summary className="cursor-pointer text-tertiary">Upload your own icon instead</summary>
      <div className="mt-2">{children}</div>
    </details>
  );
}

function BrazeUrlField({
  id,
  open,
  url,
  setUrl,
  pending,
  onSave,
}: {
  id: string;
  open: boolean;
  url: string;
  setUrl: (u: string) => void;
  pending: boolean;
  onSave: () => void;
}) {
  const body = (
    <div className="space-y-1">
      <label className="block bodyXsMedium" htmlFor={`braze-url-${id}`}>Braze URL</label>
      <div className="flex gap-2">
        <Input id={`braze-url-${id}`} size="sm" wrapperClassName="flex-1" inputClassName="bodyXs" value={url} placeholder="https://… the address Braze gives this file"
          onChange={(e) => setUrl(e.target.value)} />
        <Button type="button" variant="neutral" appearance="outline" size="sm" disabled={pending} onClick={onSave}>
          Save URL
        </Button>
      </div>
      <p className="bodyXs text-tertiary">
        Download the file, upload it to the Braze media library, then paste the returned
        HTTPS URL here so the export and the assembled email use it.
      </p>
    </div>
  );
  if (open) return body;
  return (
    <details>
      <summary className="cursor-pointer bodyXs text-tertiary">
        Put this file in Braze by hand? Record its address
      </summary>
      {body}
    </details>
  );
}

export function AssetCard({
  asset,
  canEdit,
  canApprove,
  onError,
  imageAi,
  references,
  visualDirection,
  step2,
  campaignId,
  comments,
  canComment,
  bullet = null,
  publicHost,
}: {
  /** For a bullet icon: the bullet it goes beside, from the copy. */
  bullet?: string | null;
  /** Whether the app serves images from a public host; when not, the Braze URL is pasted here. */
  publicHost: boolean;
  campaignId: string;
  /** Every comment on any version of this image, oldest first. */
  comments: CommentView[];
  canComment: boolean;
  asset: AssetRow;
  canEdit: boolean;
  canApprove: boolean;
  onError: (m: string | null) => void;
  imageAi: ImageAiStatus;
  references: AssetRow[];
  visualDirection: string;
  step2: { section: string; requirement: string } | null;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const confirm = useConfirm();
  const [url, setUrl] = useState(asset.version?.publicUrl ?? "");
  const [editingUrl, setEditingUrl] = useState(false);
  const [uploaded, setUploaded] = useState<string | null>(null);
  const uploadForm = useRef<HTMLFormElement>(null);
  const [picking, setPicking] = useState(false);
  const [reusing, setReusing] = useState(false);
  const isIcon = asset.kind === "icon";
  // Team icons come from the set, with their Braze address set once by an admin; a pasted icon would never fit the 64×64 slot.
  const takesBrazeUrl = asset.kind === "hero" || asset.kind === "spot" || appImageChannelOf(asset.kind) !== null;
  const takesReuse = takesBrazeUrl;
  const pickedIcon =
    asset.version?.source === "library_reuse"
      ? (EMAIL_ICONS.find((i) => `${i.id}.png` === asset.version?.filename) ?? null)
      : null;

  const run = (fn: () => Promise<unknown>) =>
    start(async () => {
      onError(null);
      try {
        await fn();
      } catch (e) {
        onError(errorMessage(e));
      }
    });

  const accepted = acceptedSizesText(asset.spec);
  const misfit =
    asset.kind === "hero" &&
    asset.version !== null &&
    !asset.spec.sizes.some((s) => s.width === asset.version!.width && s.height === asset.version!.height);
  const previous = asset.versions.filter((v) => v.id !== asset.version?.id);
  const openComments = comments.filter((c) => !c.resolvedAt).length;

  return (
    <div className="card space-y-3 p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="bodyMdBold">{asset.label}</h3>
          <p className="bodyXs text-tertiary">
            {isIcon
              ? bullet
                ? `Beside "${bullet}"`
                : "From the team's icon set, shown at 42px"
              : `${ASSET_KIND_LABELS[asset.kind].replace(/\s*\(.*\)$/, "")} · ${accepted}`}
          </p>
        </div>
        <Badge
          appearance="subtle"
          variant={asset.status === "approved" ? "success" : asset.status === "in_review" ? "warning" : "neutral"}
        >
          {STATUS_LABEL[asset.status] ?? asset.status.replace(/_/g, " ")}
        </Badge>
      </div>

      {asset.version ? (
        <div className="flex gap-3 rounded-sm bg-primary p-3 bodyXs">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={`/api/assets/${asset.version.id}`}
            alt={asset.version.altText ?? asset.label}
            className="h-20 w-28 shrink-0 rounded-xs border border-secondary bg-secondary object-contain"
          />
          <div className="min-w-0">
            <p className="truncate font-mono" title={asset.version.filename}>
              {asset.version.filename}
            </p>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              {pickedIcon && (
                <Badge appearance="subtle" variant="accent" size="sm">
                  team icon: {pickedIcon.label}
                </Badge>
              )}
              {asset.version.source === "braze_url" && (
                <Badge appearance="subtle" variant="accent" size="sm">
                  from Braze
                </Badge>
              )}
              {asset.version.source === "ai" && (
                <Badge appearance="subtle" variant="accent" size="sm">
                  {asset.generationModel === "placeholder" ? "placeholder" : "generated by AI"}
                </Badge>
              )}
              <a href={downloadHref(asset.version.id)} className="underline" download>
                Download
              </a>
            </div>
            <p className="mt-1 text-tertiary">
              v{asset.version.versionNo} · {asset.version.width}×
              {asset.version.height} · {(asset.version.bytes / 1024).toFixed(0)} KB
            </p>
            <p className="mt-1 text-tertiary">
              Alt: {asset.version.altText}
            </p>
            {asset.version.publicUrl && (
              <p className="mt-1 flex items-center gap-2 text-tertiary">
                <span className="shrink-0">Braze URL:</span>
                <a href={asset.version.publicUrl} className="min-w-0 truncate underline" title={asset.version.publicUrl}>
                  {asset.version.publicUrl}
                </a>
                <button type="button" className="shrink-0 underline" onClick={() => setEditingUrl(true)}>
                  Edit
                </button>
              </p>
            )}
          </div>
        </div>
      ) : (
        <p className="bodyXs text-tertiary">{isIcon ? "No icon picked yet." : "Nothing uploaded yet."}</p>
      )}

      {asset.version && canEdit && (editingUrl || !asset.version.publicUrl) && (
        <BrazeUrlField
          id={asset.id}
          open={editingUrl || !publicHost}
          url={url}
          setUrl={setUrl}
          pending={pending}
          onSave={() =>
            run(async () => {
              await setAssetPublicUrl(asset.version!.id, url.trim());
              setEditingUrl(false);
            })
          }
        />
      )}

      {misfit && (
        <Note tone="warning">
          This hero is {asset.version!.width}×{asset.version!.height}, and the chosen template takes {sizesText(asset.spec)}.
          The email cannot be assembled with it: upload or generate one at that size, or change the image in Campaign details.
        </Note>
      )}

      {canEdit && asset.version?.source === "ai" && asset.version.promptUsed && (
        <details className="bodyXs">
          <summary className="cursor-pointer text-tertiary">Prompt used</summary>
          <p className="mt-1 whitespace-pre-wrap text-tertiary">{asset.version.promptUsed}</p>
        </details>
      )}

      {previous.length > 0 && (
        <details className="bodyXs">
          <summary className="cursor-pointer text-tertiary">
            Previous versions ({previous.length})
          </summary>
          <ul className="mt-2 space-y-2">
            {previous.map((v) => (
              <li key={v.id} className="flex items-center gap-3 rounded-sm bg-primary p-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={`/api/assets/${v.id}`}
                  alt={`Version ${v.versionNo}`}
                  className="h-12 w-16 shrink-0 rounded-xs border border-secondary bg-secondary object-contain"
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-mono" title={v.filename}>
                    v{v.versionNo} · {v.filename}
                  </p>
                  <p className="text-tertiary">
                    {isIcon && v.source === "library_reuse" ? "team icon" : SOURCE_LABEL[v.source]} · {v.width}×{v.height} ·{" "}
                    {(v.bytes / 1024).toFixed(0)} KB ·{" "}
                    {new Date(v.createdAt).toLocaleDateString()}
                  </p>
                </div>
                <a href={downloadHref(v.id)} className="underline" download>
                  Download
                </a>
                {canApprove && (
                  <Button
                    type="button"
                    variant="neutral" appearance="outline" size="sm"
                    disabled={pending}
                    onClick={() => run(() => useAssetVersion(v.id))}
                  >
                    Use this version
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}

      <AssetComments
        campaignId={campaignId}
        versionId={asset.version?.id ?? null}
        comments={comments}
        canComment={canComment}
        approved={asset.status === "approved"}
      />

      {canApprove && !isIcon && (
        <GenerateImage
          asset={asset}
          imageAi={imageAi}
          references={references}
          visualDirection={visualDirection}
          step2={step2}
          onError={onError}
        />
      )}

      {canEdit && isIcon && (
        <>
          <Button loading={pending} startLoader type="button" variant="accent" size="sm" className="w-full" disabled={pending} onClick={() => setPicking(true)}>
            {pending ? "Working…" : pickedIcon ? "Change icon" : "Pick an icon"}
          </Button>
          <IconPicker
            open={picking}
            onClose={() => setPicking(false)}
            pickedId={pickedIcon?.id ?? null}
            bullet={bullet}
            onPick={(icon) => {
              setPicking(false);
              run(async () => {
                await pickLibraryIcon(asset.id, icon.id);
                router.refresh();
              });
            }}
          />
        </>
      )}

      {canEdit && (
        <>
          <UploadOwn asIcon={isIcon}>
            <form
              ref={uploadForm}
              className="space-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                const data = new FormData(e.currentTarget);
                setUploaded(null);
                run(async () => {
                  await uploadAssetVersion(data);
                  uploadForm.current?.reset();
                  setUploaded("Uploaded. The slot is waiting for approval.");
                  router.refresh();
                });
              }}
            >
              <input type="hidden" name="assetId" value={asset.id} />
              <input type="file" name="file" required className="input bodyXs" accept={asset.spec.mime.join(",")}
                aria-describedby={`sizes-${asset.id}`} />
              <p id={`sizes-${asset.id}`} className="bodyXs text-tertiary">Accepted: {accepted}</p>
              <Input name="altText" required size="sm" placeholder="Alt text (required)"
                defaultValue={asset.version?.altText ?? ""} />
              <Button loading={pending} startLoader type="submit" variant="neutral" appearance="outline" size="sm" className="w-full" disabled={pending}>
                {pending ? "Working…" : asset.version ? "Upload a new version" : "Upload"}
              </Button>
              {uploaded && <p className="bodyXs text-success">{uploaded}</p>}
            </form>
          </UploadOwn>

          {takesReuse && (
            <>
              <Button type="button" variant="neutral" appearance="outline" size="sm" className="w-full" disabled={pending} onClick={() => setReusing(true)}>
                Reuse an image from another campaign
              </Button>
              <ReuseImagePicker
                assetId={asset.id}
                open={reusing}
                onClose={() => setReusing(false)}
                onPick={(versionId) => {
                  setReusing(false);
                  run(async () => {
                    await reuseImage(asset.id, versionId);
                    router.refresh();
                  });
                }}
              />
            </>
          )}

          {takesBrazeUrl && (
            <BrazeUrlForm
              assetId={asset.id}
              accepted={accepted}
              defaultAlt={asset.version?.altText ?? ""}
              pending={pending}
              run={run}
              onDone={() => router.refresh()}
            />
          )}

          {canApprove && asset.version && asset.status !== "approved" && (
            <Button type="button" variant="accent" size="sm" className="w-full"
              disabled={pending || openComments > 0}
              title={openComments > 0 ? "Resolve the open comments on this image first" : undefined}
              onClick={() => run(() => approveAsset(asset.id))}>
              Approve this image
            </Button>
          )}

          {canApprove && (
            <Button
              type="button"
              variant="neutral" appearance="outline" size="sm" className="w-full text-tertiary"
              disabled={pending}
              onClick={async () => {
                const ok = await confirm({
                  title: `Remove the slot “${asset.label}”?`,
                  body: !asset.version
                    ? "Files stay on disk."
                    : asset.status === "approved"
                      ? "The approved image and its versions leave the campaign. Emails already assembled with it need Assemble HTML again. Files stay on disk."
                      : "The slot and its uploaded versions leave the campaign. Files stay on disk.",
                  confirmLabel: "Remove slot",
                  tone: "danger",
                });
                if (ok) run(() => removeAsset(asset.id));
              }}
            >
              Remove this slot
            </Button>
          )}
        </>
      )}
    </div>
  );
}
