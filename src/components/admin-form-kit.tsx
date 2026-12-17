"use client";

import { Button } from "@aurora-reactkit/components/button";
import { useEffect, useState } from "react";

/**
 * Local edit state that follows the server: after a save the page refreshes,
 * the new `initial` arrives, and the form adopts it instead of comparing the
 * user's edits against a stale baseline forever.
 */
export function useServerValue<T>(initial: T) {
  const [value, setValue] = useState<T>(initial);
  const [baseline, setBaseline] = useState<T>(initial);
  const key = JSON.stringify(initial);
  useEffect(() => {
    setValue(initial);
    setBaseline(initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const dirty = JSON.stringify(value) !== JSON.stringify(baseline);
  return { value, setValue, dirty, adopt: () => setBaseline(value) };
}

export function SaveRow({
  pending,
  dirty,
  onSave,
  message,
  error,
}: {
  pending: boolean;
  dirty: boolean;
  onSave: () => void;
  message: string | null;
  error: string | null;
}) {
  return (
    <div className="mt-3 flex items-center gap-3">
      <Button loading={pending} startLoader type="button" variant="accent" size="sm" disabled={pending || !dirty} onClick={onSave}>
        {pending ? "Saving…" : "Save"}
      </Button>
      {message && <span className="bodyXs text-success">{message}</span>}
      {error && <span role="alert" className="bodyXs text-critical">{error}</span>}
    </div>
  );
}
