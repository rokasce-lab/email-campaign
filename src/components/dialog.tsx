"use client";

import { Button } from "@aurora-reactkit/components/button";
import { Modal as AuroraModal, ModalContent, ModalTitle } from "@aurora-reactkit/components/modal";
import {
  createContext,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

/**
 * The one pop-up surface, on Aurora's Modal: it traps focus, closes on Escape,
 * and dims and holds the page behind it. Aurora puts focus on the panel and
 * drops it on close, so this opens on the first control (or the one with
 * `autoFocus`) and gives focus back to whatever opened it.
 */
export function Modal({
  open,
  onClose,
  title,
  description,
  children,
  /** False while something is in flight that closing would abandon. */
  dismissible = true,
  size = "normal",
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: React.ReactNode;
  children: React.ReactNode;
  dismissible?: boolean;
  /** Wide is for looking at something, not answering a question. */
  size?: "normal" | "wide";
}) {
  const opener = useRef<Element | null>(null);
  const descriptionId = useId();

  // Runs before the panel mounts, so an `autoFocus` inside has not moved focus yet.
  useLayoutEffect(() => {
    if (open) opener.current = document.activeElement;
  }, [open]);

  // Aurora passes these to Radix but leaves them out of its prop types.
  const focus = {
    onOpenAutoFocus: (e: Event) => {
      e.preventDefault();
      const panel = e.target as HTMLElement;
      (panel.querySelector<HTMLElement>(FOCUSABLE) ?? panel).focus();
    },
    onCloseAutoFocus: (e: Event) => {
      e.preventDefault();
      if (opener.current instanceof HTMLElement) opener.current.focus();
    },
  };

  return (
    <AuroraModal
      open={open}
      // Escape, the backdrop and the close button all ask to close; the owner decides.
      onOpenChange={(next) => {
        if (!next && dismissible) onClose();
      }}
    >
      <ModalContent
        aria-describedby={description ? descriptionId : undefined}
        showCloseButton={dismissible}
        closeButtonAriaLabel="Close"
        contentClassName={size === "wide" ? "md:data-[size=lg]:max-w-6xl" : undefined}
        {...focus}
      >
        <div>
          <ModalTitle>{title}</ModalTitle>
          {description && (
            <div id={descriptionId} className="mt-1.5 bodySm text-tertiary">
              {description}
            </div>
          )}
          {children}
        </div>
      </ModalContent>
    </AuroraModal>
  );
}

const FOCUSABLE = "input:not(:disabled, [type=hidden]), textarea:not(:disabled), button:not(:disabled), a[href]";

export type ConfirmOptions = {
  /** The question, naming the thing: "Remove the slot “Hero image”?" */
  title: string;
  /** What happens if they go ahead. */
  body?: React.ReactNode;
  /** The action in its own words, never "OK". */
  confirmLabel: string;
  cancelLabel?: string;
  /** Red for something that removes or discards. */
  tone?: "default" | "danger";
};

type Ask = (options: ConfirmOptions) => Promise<boolean>;

/** Outside the provider (a test, a story) the browser's own prompt still answers. */
const browserConfirm: Ask = async ({ title, body }) =>
  window.confirm(typeof body === "string" ? `${title} ${body}` : title);

const ConfirmContext = createContext<Ask>(browserConfirm);

/**
 * One confirm dialog for the whole app. `const confirm = useConfirm()` and
 * `if (!(await confirm({ … }))) return;` where a `window.confirm` used to be.
 */
export function ConfirmProvider({ children }: { children: React.ReactNode }) {
  const [request, setRequest] = useState<{
    options: ConfirmOptions;
    resolve: (answer: boolean) => void;
  } | null>(null);

  const ask = useCallback<Ask>(
    (options) => new Promise<boolean>((resolve) => setRequest({ options, resolve })),
    [],
  );
  const settle = (answer: boolean) => {
    request?.resolve(answer);
    setRequest(null);
  };

  const options = request?.options;
  return (
    <ConfirmContext.Provider value={ask}>
      {children}
      <Modal
        open={request !== null}
        onClose={() => settle(false)}
        title={options?.title ?? ""}
        description={options?.body}
      >
        {/* Cancel comes first in the DOM, so it is what Enter lands on by default. */}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <Button type="button" variant="neutral" appearance="outline" size="sm" onClick={() => settle(false)}>
            {options?.cancelLabel ?? "Cancel"}
          </Button>
          <Button
            type="button"
            variant={options?.tone === "danger" ? "critical" : "accent"} size="sm"
            onClick={() => settle(true)}
          >
            {options?.confirmLabel}
          </Button>
        </div>
      </Modal>
    </ConfirmContext.Provider>
  );
}

export const useConfirm = (): Ask => useContext(ConfirmContext);
