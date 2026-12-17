import Link from "next/link";
import { fieldLabel } from "@/lib/field-labels";
import type { ChangeRequestView } from "@/components/copy-items";

/**
 * What the copywriter asked to change, item by item, with who asked. Each row
 * opens its item: by link from the progress card, by callback inside the send,
 * where the item is already on the page.
 */
export function ChangeRequestList({
  requests,
  hrefFor,
  onSelect,
  withSend = false,
}: {
  requests: ChangeRequestView[];
  hrefFor?: (itemId: string) => string;
  onSelect?: (itemId: string) => void;
  /** Name the send too, when the list spans several. */
  withSend?: boolean;
}) {
  return (
    <ul className="space-y-1.5">
      {requests.map((r, n) => {
        const name = [withSend ? r.touchpointName : "", r.label, r.variantLabel].filter(Boolean).join(" · ");
        const where = r.fieldPath ? ` (${fieldLabel(r.fieldPath)})` : "";
        return (
          <li key={`${r.itemId}:${n}`} className="bodyXs">
            {hrefFor ? (
              <Link href={hrefFor(r.itemId)} className="font-medium underline underline-offset-2">
                {name}
              </Link>
            ) : (
              <button type="button" className="font-medium underline underline-offset-2" onClick={() => onSelect?.(r.itemId)}>
                {name}
              </button>
            )}
            {where}: {r.body}{" "}
            <span className="text-tertiary">Asked by {r.authorName}.</span>
          </li>
        );
      })}
    </ul>
  );
}
