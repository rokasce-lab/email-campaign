"use client";

import { useEffect } from "react";
import { focusField } from "@/components/spec-fields";

/** Puts the cursor in the field a link named with `?focus=`, once, after the page has mounted. */
export function FocusOnLoad({ path }: { path: string | undefined }) {
  useEffect(() => {
    if (path) focusField(path);
  }, [path]);
  return null;
}
