"use client";

import { Button } from "@aurora-reactkit/components/button";
import { useState } from "react";
import { MessageSketch } from "@/components/app-message-preview";
import type { AppImages } from "@/lib/spec/app-images";
import { CHANNEL_LABEL, type ItemView } from "@/components/copy-items";
import { Modal } from "@/components/dialog";
import { Segmented } from "@/components/segmented";

/**
 * One send, large: its email at full size beside every app message written
 * for it, from the copy saved now. The previews beside the editor are small
 * because the editor needs the room; this is where a reviewer looks properly.
 */
export function SendPreview({
  open,
  onClose,
  campaignId,
  sendName,
  items,
  initialItemId,
  appImages,
}: {
  appImages: AppImages;
  open: boolean;
  onClose: () => void;
  campaignId: string;
  sendName: string;
  /** Every item of the send. */
  items: ItemView[];
  /** The email to show first, when the reader came from one. */
  initialItemId: string | null;
}) {
  const emails = items.filter((i) => i.channel === "email");
  const others = items.filter((i) => i.channel !== "email");
  const [emailId, setEmailId] = useState<string | null>(null);
  const [width, setWidth] = useState<"desktop" | "mobile">("desktop");
  const email = emails.find((e) => e.id === (emailId ?? initialItemId)) ?? emails[0] ?? null;
  const subject =
    email?.payload?.channel === "email"
      ? (email.payload.subjectOptions[email.payload.subjectChosen] ?? email.payload.subjectOptions[0])?.text
      : null;
  const preheader = email?.payload?.channel === "email" ? email.payload.preheader.text : null;

  return (
    <Modal open={open} onClose={onClose} title={`${sendName}: how it looks`} description="From the copy saved now." size="wide">
      <div className={`mt-4 grid grid-cols-[minmax(0,1fr)] gap-6 ${email && others.length ? "lg:grid-cols-[minmax(0,1fr)_340px]" : ""}`}>
        {email && (
          <section aria-label="Email" className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="bodyMdBold">Email</h3>
              {emails.length > 1 && (
                <Segmented
                  label="Email version"
                  value={email.id}
                  onChange={setEmailId}
                  options={emails.map((e) => ({ value: e.id, label: e.variantLabel || "Email" }))}
                />
              )}
              <Segmented
                label="Preview width"
                className="ml-auto"
                value={width}
                onChange={setWidth}
                options={[{ value: "desktop", label: "Desktop" }, { value: "mobile", label: "Mobile" }]}
              />
            </div>
            <p className="mt-3 bodySm [overflow-wrap:anywhere]">
              <strong>{subject || "No subject yet"}</strong>
              {preheader && <span className="ml-2 text-tertiary">{preheader}</span>}
            </p>
            <div className="mt-3 overflow-x-auto rounded-sm bg-tertiary p-3">
              <iframe
                key={`${email.id}:${email.versionId}`}
                title={`Email preview, ${email.variantLabel || sendName}`}
                // Same origin so the session cookie reaches /api/assets; scripts stay blocked.
                sandbox="allow-same-origin"
                src={`/campaigns/${campaignId}/preview/${email.id}`}
                className="mx-auto block h-[max(420px,calc(100vh-17rem))] border-0 bg-secondary"
                style={{ width: width === "desktop" ? 680 : 390 }}
              />
            </div>
          </section>
        )}

        {others.length > 0 && (
          <section aria-label="App messages" className="min-w-0">
            <h3 className="bodyMdBold">App messages</h3>
            <ul className={`mt-3 space-y-4 ${email ? "lg:max-h-[calc(100vh-13rem)] lg:overflow-y-auto lg:overscroll-contain lg:pr-1" : "grid gap-4 space-y-0 sm:grid-cols-2 lg:grid-cols-3"}`}>
              {others.map((item) => (
                <li key={item.id} className="rounded-sm bg-tertiary p-3">
                  <p className="mb-2 body2xsMedium text-tertiary">
                    {[CHANNEL_LABEL[item.channel] ?? item.channel, item.variantLabel].filter(Boolean).join(" · ")}
                  </p>
                  <div className="mx-auto max-w-[320px]">
                    <MessageSketch payload={item.payload} appImages={appImages} />
                  </div>
                </li>
              ))}
            </ul>
            <p className="mt-2 bodyXs text-tertiary">
              Sketches of each message&apos;s shape. Braze, or the account page for the banner, decides the final look.
            </p>
          </section>
        )}
      </div>
      <div className="mt-5 flex justify-end">
        <Button type="button" variant="accent" appearance="outline" size="sm" onClick={onClose}>
          Close
        </Button>
      </div>
    </Modal>
  );
}
