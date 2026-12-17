"use client";

import { Button } from "@aurora-reactkit/components/button";
import { Input } from "@aurora-reactkit/components/input";
import { useEffect, useState } from "react";
import { pasteBrazeImage, reusableImages, type ReusableImage } from "@/server/actions/assets";
import { Modal } from "@/components/dialog";
import { errorMessage } from "@/lib/error-message";

const HOSTING_LABEL: Record<NonNullable<ReusableImage["hosting"]>, string> = {
  braze: "Already in Braze",
  public_url: "Has a public URL",
};

/** Images approved in other campaigns that fit this slot; picking one closes it. */
export function ReuseImagePicker({
  assetId,
  open,
  onClose,
  onPick,
}: {
  assetId: string;
  open: boolean;
  onClose: () => void;
  onPick: (versionId: string) => void;
}) {
  const [images, setImages] = useState<ReusableImage[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setImages(null);
    setError(null);
    reusableImages(assetId).then(setImages, (e) => setError(errorMessage(e)));
  }, [open, assetId]);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Reuse an image"
      description="Approved in another campaign, at a size this template takes. It comes in as a new version waiting for approval."
      size="wide"
    >
      {error && <p className="mt-4 bodySm text-critical">{error}</p>}
      {!images && !error && <p className="mt-4 bodySm text-tertiary">Loading…</p>}
      {images?.length === 0 && (
        <p className="mt-4 bodySm text-tertiary">
          No approved image from another campaign fits this slot yet. Upload one, paste a Braze address or generate it.
        </p>
      )}
      {images && images.length > 0 && (
        <ul className="mt-4 grid max-h-[60vh] grid-cols-1 gap-2 overflow-y-auto sm:grid-cols-2 md:grid-cols-3">
          {images.map((image) => (
            <li key={image.versionId}>
              <button
                type="button"
                onClick={() => onPick(image.versionId)}
                className="flex w-full flex-col gap-1 rounded-sm border border-secondary bg-secondary p-2 text-left bodyXs hover:bg-primary"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={`/api/assets/${image.versionId}`}
                  alt={image.altText ?? ""}
                  className="h-28 w-full rounded-xs border border-secondary bg-primary object-contain"
                />
                <span className="font-medium">{image.campaignName}</span>
                <span className="text-tertiary">
                  {image.width}×{image.height}
                  {image.hosting ? ` · ${HOSTING_LABEL[image.hosting]}` : " · Uploads to Braze with the emails"}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-4 flex justify-end">
        <Button type="button" variant="neutral" appearance="outline" size="sm" onClick={onClose}>
          Close
        </Button>
      </div>
    </Modal>
  );
}

/** An address from the Braze media library, used as the slot's next version. */
export function BrazeUrlForm({
  assetId,
  accepted,
  defaultAlt,
  pending,
  run,
  onDone,
}: {
  assetId: string;
  accepted: string;
  defaultAlt: string;
  pending: boolean;
  run: (fn: () => Promise<unknown>) => void;
  onDone: () => void;
}) {
  const [url, setUrl] = useState("");
  const [alt, setAlt] = useState(defaultAlt);
  return (
    <details className="bodyXs">
      <summary className="cursor-pointer text-tertiary">Paste a Braze image URL</summary>
      <form
        className="mt-2 space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          run(async () => {
            await pasteBrazeImage({ assetId, url, altText: alt });
            setUrl("");
            onDone();
          });
        }}
      >
        <Input
          size="sm" inputClassName="bodyXs"
          type="url"
          required
          value={url}
          placeholder="https://braze-images.com/appboy/communication/assets/…"
          aria-label="Braze image URL"
          onChange={(e) => setUrl(e.target.value)}
        />
        <Input size="sm" required value={alt} placeholder="Alt text (required)" aria-label="Alt text"
          onChange={(e) => setAlt(e.target.value)} />
        <p className="text-tertiary">
          From the Braze media library, at {accepted}. The email points at it there, so it is not uploaded again.
        </p>
        <Button loading={pending} startLoader type="submit" variant="neutral" appearance="outline" size="sm" className="w-full" disabled={pending}>
          {pending ? "Working…" : "Use this image"}
        </Button>
      </form>
    </details>
  );
}
