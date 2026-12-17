/**
 * The forms on the page that can hold edits not yet saved. A header move acts
 * on what is saved, so it runs through `saveThen`: every form with unsaved
 * edits saves first, and the move runs only when all of them saved.
 */
export type SaveResult = { ok: true } | { ok: false; message: string };

export type UnsavedForm = {
  isDirty(): boolean;
  save(): Promise<SaveResult>;
};

const forms = new Set<UnsavedForm>();

/** Registers a form for as long as it is mounted; call the returned function to unregister. */
export function registerForm(form: UnsavedForm): () => void {
  forms.add(form);
  return () => {
    forms.delete(form);
  };
}

export const hasUnsavedForms = (): boolean => [...forms].some((f) => f.isDirty());

/** Saves every form with unsaved edits, then runs `action`; the first refused save stops both. */
export async function saveThen(action: () => Promise<void>): Promise<SaveResult> {
  for (const form of [...forms]) {
    if (!form.isDirty()) continue;
    const result = await form.save();
    if (!result.ok) return result;
  }
  await action();
  return { ok: true };
}
