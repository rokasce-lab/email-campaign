"use client";

import { Button } from "@aurora-reactkit/components/button";
import { Input } from "@aurora-reactkit/components/input";
import { useRef, useState, useTransition } from "react";
import { errorMessage } from "@/lib/error-message";
import { useRouter } from "next/navigation";
import { useConfirm } from "@/components/dialog";
import { removeAsset, uploadReferenceImage } from "@/server/actions/assets";

export type ReferenceImage = {
  id: string;
  label: string;
  versionId: string | null;
  filename: string | null;
  bytes: number | null;
};

/**
 * Reference images for the visual: "make it look like this". They are context
 * for the designer today and for image generation later, so they are never
 * required, never approved and never assembled into an email.
 *
 * `upload` and `remove` default to the asset actions; the visuals form passes
 * its own, which also record the image on the channel it belongs to.
 */
export function BriefReferences({
  campaignId,
  references,
  canUpload,
  upload = async (data) => void (await uploadReferenceImage(data)),
  remove = removeAsset,
}: {
  campaignId: string;
  references: ReferenceImage[];
  canUpload: boolean;
  upload?: (data: FormData) => Promise<void>;
  remove?: (assetId: string) => Promise<void>;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [pending, start] = useTransition();
  const confirm = useConfirm();
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="space-y-3">
      <div>
        <p className="label">Reference images</p>
        <p className="bodyXs text-tertiary">
          Screenshots, past visuals, mood images — anything that shows what you mean.
          PNG, JPEG, GIF or WebP up to 5 MB. These are never sent to customers.
        </p>
      </div>

      {references.length > 0 && (
        <div className="flex flex-wrap gap-3">
          {references.map((r) => (
            <figure key={r.id} className="w-40">
              {r.versionId ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={`/api/assets/${r.versionId}`}
                  alt={r.label}
                  className="h-28 w-40 rounded-sm border border-secondary object-cover"
                />
              ) : (
                <div className="flex h-28 w-40 items-center justify-center rounded-sm border border-dashed border-secondary bodyXs text-tertiary">
                  no file
                </div>
              )}
              <figcaption className="mt-1 flex items-center gap-1 bodyXs" title={r.filename ?? r.label}>
                <span className="min-w-0 flex-1 truncate">{r.label}</span>
                {canUpload && (
                  <button
                    type="button"
                    aria-label={`Remove ${r.label}`}
                    className="shrink-0 text-tertiary hover:text-critical"
                    disabled={pending}
                    onClick={async () => {
                      const ok = await confirm({
                        title: `Remove the reference “${r.label}”?`,
                        body: "It stops being shown to the designer and the image model.",
                        confirmLabel: "Remove reference",
                        tone: "danger",
                      });
                      if (!ok) return;
                      setError(null);
                      start(async () => {
                        try {
                          await remove(r.id);
                          router.refresh();
                        } catch (err) {
                          setError(errorMessage(err));
                        }
                      });
                    }}
                  >
                    ×
                  </button>
                )}
              </figcaption>
            </figure>
          ))}
        </div>
      )}

      {canUpload && (
        <form
          ref={formRef}
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            data.set("campaignId", campaignId);
            setError(null);
            start(async () => {
              try {
                await upload(data);
                formRef.current?.reset();
                router.refresh();
              } catch (err) {
                setError(errorMessage(err));
              }
            });
          }}
        >
          <input
            type="file"
            name="file"
            required
            accept="image/png,image/jpeg,image/gif,image/webp"
            className="input bodyXs"
          />
          <Input
            name="note"
            size="sm" wrapperClassName="min-w-56 flex-1"
            placeholder="What to take from it (optional)"
          />
          <Button loading={pending} startLoader type="submit" variant="accent" appearance="outline" size="sm" disabled={pending}>
            {pending ? "Uploading…" : "Add reference"}
          </Button>
        </form>
      )}
      {error && <p role="alert" className="bodyXs text-critical">{error}</p>}
    </div>
  );
}
