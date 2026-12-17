import { afterEach, describe, expect, it } from "vitest";
import { hasUnsavedForms, registerForm, saveThen, type SaveResult } from "@/lib/unsaved-forms";

/**
 * A header move acts on what is saved. A form holding edits saves before the
 * move runs, and a save that is refused stops the move with the form's reason.
 */
const log: string[] = [];
const unregister: Array<() => void> = [];

function form(name: string, opts: { dirty: boolean; result?: SaveResult }) {
  let dirty = opts.dirty;
  unregister.push(
    registerForm({
      isDirty: () => dirty,
      save: async () => {
        log.push(`save ${name}`);
        const result = opts.result ?? { ok: true };
        if (result.ok) dirty = false;
        return result;
      },
    }),
  );
}

const move = async () => {
  log.push("move");
};

afterEach(() => {
  unregister.splice(0).forEach((off) => off());
  log.length = 0;
});

describe("saveThen", () => {
  it("saves a form with unsaved edits before the move", async () => {
    form("details", { dirty: true });
    expect(hasUnsavedForms()).toBe(true);
    expect(await saveThen(move)).toEqual({ ok: true });
    expect(log).toEqual(["save details", "move"]);
    expect(hasUnsavedForms()).toBe(false);
  });

  it("leaves a form with nothing unsaved alone", async () => {
    form("visuals", { dirty: false });
    await saveThen(move);
    expect(log).toEqual(["move"]);
  });

  it("does not move when a save is refused, and returns the form's reason", async () => {
    const refused = { ok: false as const, message: "Copy already exists for Main; this change would remove that cell." };
    form("details", { dirty: true, result: refused });
    expect(await saveThen(move)).toEqual(refused);
    expect(log).toEqual(["save details"]);
    expect(hasUnsavedForms()).toBe(true);
  });

  it("forgets a form once it unmounts", async () => {
    form("details", { dirty: true });
    unregister.splice(0).forEach((off) => off());
    expect(hasUnsavedForms()).toBe(false);
    await saveThen(move);
    expect(log).toEqual(["move"]);
  });
});
