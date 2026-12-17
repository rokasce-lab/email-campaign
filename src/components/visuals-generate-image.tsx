"use client";

import { Checkbox } from "@aurora-reactkit/components/checkbox";
import { Note } from "@/components/note";
import { Textarea } from "@aurora-reactkit/components/textarea";
import { Button } from "@aurora-reactkit/components/button";
import { Input } from "@aurora-reactkit/components/input";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { imageJobStatus, startAssetImage, type ImageAiStatus } from "@/server/actions/assets";
import { errorMessage } from "@/lib/error-message";
import type { AssetRow } from "@/components/visuals-assets";

/**
 * "Make this image": the brief's direction (editable), the references to show
 * the model, alt text, one button. The image is made by a background job, so a
 * proxy timeout cannot cut it; the card polls and refreshes when it lands.
 */
export function GenerateImage({
  asset,
  imageAi,
  references,
  visualDirection,
  step2,
  onError,
}: {
  asset: AssetRow;
  imageAi: ImageAiStatus;
  references: AssetRow[];
  visualDirection: string;
  step2: { section: string; requirement: string } | null;
  onError: (m: string | null) => void;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [direction, setDirection] = useState(visualDirection);
  const [alt, setAlt] = useState("");
  // Every reference is shown to the model unless the person unticks it — so a
  // reference added after this card mounted is included too.
  const [excluded, setExcluded] = useState<Set<string>>(() => new Set());
  const [pending, start] = useTransition();
  const [result, setResult] = useState<string | null>(null);
  const [running, setRunning] = useState(false);

  // An image already being made for this slot (started before a reload, or by
  // someone else) is picked up and followed like one started here.
  useEffect(() => {
    let stale = false;
    imageJobStatus(asset.id)
      .then((v) => !stale && v && (v.status === "queued" || v.status === "running") && setRunning(true))
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [asset.id]);

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(async () => {
      try {
        const v = await imageJobStatus(asset.id);
        if (!v || v.status === "queued" || v.status === "running") return;
        setRunning(false);
        if (v.status === "failed") onError(v.error);
        else if (v.status === "done" && v.outcome.ok) {
          const o = v.outcome;
          setResult(
            `Version ${o.versionNo} ready${o.placeholder ? " (placeholder)" : ` from ${o.model}`} in ${Math.round(o.latencyMs / 1000)} s${
              o.costUsdMicros != null ? ` · $${(o.costUsdMicros / 1_000_000).toFixed(3)}` : ""
            }${o.describedReferences ? ` · ${o.describedReferences} reference(s) described` : ""}.`,
          );
        }
        router.refresh();
      } catch {
        // A missed poll is retried on the next tick.
      }
    }, 2000);
    return () => clearInterval(timer);
  }, [running, asset.id, onError, router]);
  const usable = references.filter((r) => r.version);
  const chosen = usable.filter((r) => !excluded.has(r.id)).map((r) => r.id);

  if (asset.kind === "gif")
    return null; // an animated GIF is not something a still-image model produces

  if (!imageAi.available)
    return (
      <p className="rounded-sm bg-primary p-2 bodyXs text-tertiary">
        <span className="font-medium">Generate with AI</span> is off — {imageAi.reason}
      </p>
    );

  return (
    <div className="rounded-sm border border-secondary p-3 bodyXs">
      <button
        type="button"
        className="flex w-full items-center justify-between text-left"
        onClick={() => setOpen((o) => !o)}
      >
        <span className="font-medium">
          {running ? "Drafting with AI… usually 10–60 s" : asset.version ? "Generate another version with AI" : "Generate with AI"}
        </span>
        <span className="text-tertiary">
          {imageAi.placeholder ? "placeholder mode" : imageAi.model} {open ? "▴" : "▾"}
        </span>
      </button>

      {open && (
        <div className="mt-3 space-y-3">
          {imageAi.placeholder && (
            <Note tone="warning">
              No image model is configured, so this produces a labelled placeholder card. The
              rest of the flow — version, approval, assembly — is real.
            </Note>
          )}
          <label className="block space-y-1">
            <span className="label">What the image should show</span>
            <Textarea
              size="sm"
              value={direction}
              onChange={(e) => setDirection(e.target.value)}
              placeholder="A calm family scene at home, phone in the foreground, brand blue background…"
            />
            <span className="text-tertiary">
              {step2
                ? `${visualDirection.trim() ? `Prefilled from the ${step2.section} visual description above.` : "Leave it empty and the AI writes it from Campaign details."} The visual requirement (${step2.requirement || "not set yet"}), every field of Campaign details and the approved header are added as context; the image is told to carry no text or logos.`
                : "Prefilled from the brief. The approved header and copy on the visual are added as context automatically; the image is told to carry no text or logos."}
            </span>
          </label>

          {usable.length > 0 ? (
            <fieldset className="space-y-1">
              <legend className="label">Reference images to show the model</legend>
              <div className="flex flex-wrap gap-2">
                {usable.map((r) => {
                  const on = !excluded.has(r.id);
                  return (
                    <div
                      key={r.id}
                      className={`rounded-sm border p-1.5 ${on ? "border-accent" : "border-secondary opacity-70"}`}
                    >
                      <Checkbox
                        checked={on}
                        onChange={() =>
                          setExcluded((s) => {
                            const next = new Set(s);
                            if (on) next.add(r.id);
                            else next.delete(r.id);
                            return next;
                          })
                        }
                        label={
                          <span className="flex cursor-pointer items-center gap-2 bodyXs">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={`/api/assets/${r.version!.id}`} alt="" className="h-10 w-14 rounded-xs object-cover" />
                            <span className="max-w-32 truncate">{r.label}</span>
                          </span>
                        }
                      />
                    </div>
                  );
                })}
              </div>
              <p className="text-tertiary">
                {imageAi.describesReferences
                  ? "A vision model describes these into the prompt — the gateway's image endpoint takes no pictures directly."
                  : "Only the notes on these images reach the prompt right now."}
              </p>
            </fieldset>
          ) : (
            <p className="text-tertiary">
              No reference images yet. Add some {step2 ? `to the ${step2.section} section` : "at the top of this tab"} to steer the mood and palette.
            </p>
          )}

          <label className="block space-y-1">
            <span className="label">Alt text</span>
            <Input
              size="sm"
              value={alt}
              onChange={(e) => setAlt(e.target.value)}
              placeholder="Defaults to the copy on the visual, or the direction"
            />
          </label>

          <div className="flex items-center gap-3">
            <Button loading={running || pending} startLoader
              type="button"
              variant="accent" size="sm"
              disabled={pending || running || (!step2 && !direction.trim() && !visualDirection.trim())}
              onClick={() => {
                onError(null);
                setResult(null);
                start(async () => {
                  try {
                    const out = await startAssetImage({
                      assetId: asset.id,
                      direction,
                      referenceAssetIds: chosen,
                      altText: alt.trim() || undefined,
                    });
                    if (!out.ok) return onError(out.error);
                    setRunning(true);
                  } catch (e) {
                    onError(errorMessage(e));
                  }
                });
              }}
            >
              {running ? "Generating…" : pending ? "Starting…" : "Generate image"}
            </Button>
            {running && (
              <span className="text-tertiary">Usually 10–60 s. You can leave this page; the image arrives on the card.</span>
            )}
            {result && <span className="text-success">{result}</span>}
          </div>
        </div>
      )}
    </div>
  );
}
