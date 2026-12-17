"use client";

import { useEffect, useLayoutEffect, useRef } from "react";
import { registerForm, type SaveResult } from "@/lib/unsaved-forms";

/**
 * Makes a form's unsaved edits visible to the header moves, which save them
 * before moving, and warns before the tab is closed or reloaded with them.
 */
export function useUnsavedForm(dirty: boolean, save: () => Promise<SaveResult>): void {
  const current = useRef({ dirty, save });
  useLayoutEffect(() => {
    current.current = { dirty, save };
  });

  useEffect(
    () =>
      registerForm({
        isDirty: () => current.current.dirty,
        save: () => current.current.save(),
      }),
    [],
  );

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
}
