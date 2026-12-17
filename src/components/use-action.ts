"use client";

import { useState, useTransition } from "react";
import { errorMessage } from "@/lib/error-message";

/**
 * A server action started from a button: pending while it runs, and its
 * failure kept as a message to show beside the button. Each run clears the
 * previous message first.
 */
export function useAction() {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const run = (action: () => Promise<void>) =>
    start(async () => {
      setError(null);
      try {
        await action();
      } catch (e) {
        setError(errorMessage(e));
      }
    });

  return { pending, error, setError, run };
}
