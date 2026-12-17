import { Badge } from "@aurora-reactkit/components/badge";
import { Button } from "@aurora-reactkit/components/button";
import type { CopyPayload } from "@/lib/schemas/copy";
import { CHANNEL_LABEL } from "@/components/copy-items";
import type { AppImages } from "@/lib/spec/app-images";
import { withLinkLabels } from "@/lib/copy-links";

/**
 * How a push, slide-up, modal, content card or account banner reads, from the copy
 * saved now. A sketch of the message's shape, not Braze's renderer: it exists
 * so a reviewer sees a 28-character push title as a title in a banner, not as
 * a row in a table.
 */
export function AppMessagePreview({
  payload,
  appImages,
  onEnlarge,
}: {
  payload: CopyPayload | null;
  appImages: AppImages;
  onEnlarge?: () => void;
}) {
  return (
    <section className="card p-4" aria-label="Message preview">
      <div className="flex items-center gap-2">
        <h3 className="bodyMdBold">Last saved copy</h3>
        {payload && (
          <Badge appearance="subtle" size="sm">
            {CHANNEL_LABEL[payload.channel as keyof typeof CHANNEL_LABEL] ?? payload.channel}
          </Badge>
        )}
        {onEnlarge && (
          <Button type="button" variant="neutral" appearance="outline" size="sm" className="ml-auto" onClick={onEnlarge}>
            See the whole send
          </Button>
        )}
      </div>
      <div className="mt-3 flex justify-center rounded-sm bg-tertiary p-4">
        <div className="w-full max-w-[320px]">
          <MessageSketch payload={payload} appImages={appImages} />
        </div>
      </div>
      {payload && (
        <p className="mt-2 bodyXs text-tertiary">
          {payload.channel === "ucp_banner"
            ? "A sketch of the shape. The account page decides the final look."
            : "A sketch of the shape. Braze decides the final look on each device."}
        </p>
      )}
    </section>
  );
}

const Empty = ({ children }: { children: React.ReactNode }) => (
  <p className="rounded-md border border-dashed border-primary bg-secondary/60 p-6 text-center bodyXs text-tertiary">
    {children}
  </p>
);

/** Copy that is still empty shows as a muted placeholder, so a missing title is visible. */
const Text = ({ value, placeholder, className }: { value: string; placeholder: string; className?: string }) =>
  value.trim() ? (
    <p className={`whitespace-pre-wrap break-words ${className ?? ""}`}>{withLinkLabels(value)}</p>
  ) : (
    <p className={`italic text-tertiary ${className ?? ""}`}>{placeholder}</p>
  );

/** One message's sketch, or a note that nothing is saved for it yet. */
export const MessageSketch = ({ payload, appImages }: { payload: CopyPayload | null; appImages: AppImages }) =>
  payload ? <Sketch payload={payload} appImages={appImages} /> : <Empty>Nothing saved yet.</Empty>;

function Sketch({ payload, appImages }: { payload: CopyPayload; appImages: AppImages }) {
  if (payload.channel === "push" || payload.channel === "mini_inapp")
    return (
      <div className="rounded-lg bg-secondary/95 p-3 shadow-sm ring-1 ring-neutral-1000/5">
        <div className="flex items-center gap-2 bodyXs text-tertiary">
          <span aria-hidden className="h-4 w-4 rounded-xs bg-accent" />
          <span className="font-medium">App</span>
          <span className="ml-auto">now</span>
        </div>
        <Text value={payload.title.text} placeholder="Title" className="mt-1.5 bodySmBold" />
        <Text value={payload.body.text} placeholder="Body" className="mt-0.5 text-[13px] text-secondary" />
      </div>
    );

  if (payload.channel === "ucp_banner")
    return (
      <div className="overflow-hidden rounded-md bg-secondary shadow-sm ring-1 ring-neutral-1000/5">
        <div aria-hidden className="flex items-center gap-1.5 border-b border-secondary bg-primary px-3 py-2">
          <span className="h-2 w-2 rounded-full bg-neutral-300" />
          <span className="h-2 w-2 rounded-full bg-neutral-300" />
          <span className="ml-2 h-2 w-24 rounded-xs bg-neutral-200" />
        </div>
        <div className="border-l-4 border-accent bg-accent-subtle px-3 py-2.5">
          <Text value={payload.title.text} placeholder="Header" className="bodySmBold" />
          <Text value={payload.body.text} placeholder="Body message" className="mt-0.5 text-[13px] text-secondary" />
        </div>
        <div aria-hidden className="space-y-2 p-3">
          <span className="block h-2 w-3/4 rounded-xs bg-tertiary" />
          <span className="block h-2 w-1/2 rounded-xs bg-tertiary" />
        </div>
      </div>
    );

  if (payload.channel === "slide_up")
    return (
      <div className="flex min-h-40 flex-col justify-end rounded-lg bg-secondary p-2 shadow-sm ring-1 ring-neutral-1000/5">
        <div className="flex items-center gap-2 rounded-md bg-inverse px-3 py-2.5 text-primary-on-color">
          <Text value={payload.body.text} placeholder="Body" className="min-w-0 flex-1 text-[13px]" />
          <span aria-hidden className="text-tertiary">›</span>
        </div>
      </div>
    );

  if (payload.channel === "modal" || payload.channel === "content_card") {
    const image = appImages[payload.channel];
    return (
      <div className="overflow-hidden rounded-lg bg-secondary shadow-sm ring-1 ring-neutral-1000/5">
        {image ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={`/api/assets/${image}`} alt="" className="block h-auto w-full" />
        ) : (
          <div aria-hidden className="flex h-28 items-center justify-center bg-tertiary bodyXs text-tertiary">
            Visual
          </div>
        )}
        <div className="space-y-2 p-4">
          <Text value={payload.title.text} placeholder="Title" className="bodyMdBold" />
          {payload.bodyParagraphs.map((p, i) => (
            <Text key={i} value={p.text} placeholder="Body" className="text-[13px] text-secondary" />
          ))}
          {payload.bullets.length > 0 && (
            <ul className="list-disc space-y-1 pl-4 text-[13px] text-secondary">
              {payload.bullets.map((b, i) => (
                <li key={i}>{withLinkLabels(b.text).trim() || <span className="italic text-tertiary">Bullet</span>}</li>
              ))}
            </ul>
          )}
          {payload.offerLine.text.trim() && (
            <p className="whitespace-pre-wrap text-[13px] font-medium">{payload.offerLine.text}</p>
          )}
          {payload.extraText.text.trim() && (
            <p className="whitespace-pre-wrap bodyXs text-tertiary">{payload.extraText.text}</p>
          )}
          <div className="pt-1">
            <span className="block rounded-full bg-inverse px-4 py-2 text-center text-[13px] font-bold text-primary-on-color">
              {payload.cta.label.text.trim() || <span className="font-normal italic text-disabled">CTA label</span>}
            </span>
          </div>
        </div>
      </div>
    );
  }

  if (payload.channel === "maxi_inapp")
    return (
      <div className="space-y-2 rounded-lg bg-secondary p-4 shadow-sm ring-1 ring-neutral-1000/5">
        <Text value={payload.title.text} placeholder="Title" className="bodyMdBold" />
        <Text value={payload.offerLine.text} placeholder="Offer line" className="text-[13px] text-secondary" />
        <span className="block rounded-full bg-inverse px-4 py-2 text-center text-[13px] font-bold text-primary-on-color">
          {payload.cta.label.text.trim() || <span className="font-normal italic text-disabled">CTA</span>}
        </span>
      </div>
    );

  return <Empty>No preview for this kind of item.</Empty>;
}
