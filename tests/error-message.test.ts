import { describe, expect, it } from "vitest";
import { errorMessage } from "@/lib/error-message";
import { markUserFacing, userError } from "@/server/user-error";

/**
 * A production build hands the browser only an error's `digest`; the message
 * is gone. `userError` puts the sentence in the digest and `errorMessage`
 * reads it back, so "Image is 601×450…" survives `next start`.
 */
describe("user-facing errors across the server-action boundary", () => {
  it("carries the message in the digest", () => {
    const e = userError("Image is 601×450; the hero slot needs exactly 600×450.") as Error & { digest?: string };
    expect(e.digest).toBe(e.message);
    expect(errorMessage(e)).toBe("Image is 601×450; the hero slot needs exactly 600×450.");
  });

  it("reads the digest when the message has been masked", () => {
    const masked = Object.assign(
      new Error("An error occurred in the Server Components render. The specific message is omitted in production builds…"),
      { digest: "Alt text is required — an image with no alt text fails the assembly gate." },
    );
    expect(errorMessage(masked)).toBe("Alt text is required — an image with no alt text fails the assembly gate.");
  });

  it("ignores Next's own digests and hashed ones", () => {
    expect(errorMessage(Object.assign(new Error("boom"), { digest: "NEXT_REDIRECT;push;/x" }))).toBe("boom");
    expect(errorMessage(Object.assign(new Error("boom"), { digest: "1234567890" }))).toBe("boom");
  });

  it("falls back to a sentence for anything else", () => {
    expect(errorMessage(null)).toMatch(/Something went wrong/);
    expect(errorMessage("plain string")).toBe("plain string");
    const masked = new Error("An error occurred in the Server Components render.");
    expect(errorMessage(masked)).toMatch(/Something went wrong/);
  });

  it("stamps subclasses the same way", () => {
    class Custom extends Error {
      constructor(m: string) {
        super(m);
        markUserFacing(this);
      }
    }
    expect(errorMessage(new Custom("Not signed in"))).toBe("Not signed in");
  });
});

describe("a page older than the server", () => {
  it("says to reload, for every way Next.js reports a server action it no longer has", () => {
    const reload = "This page is from an older version of the app. Reload the page (Ctrl+Shift+R or Cmd+Shift+R), then try again.";
    expect(errorMessage(new Error('Failed to find Server Action "402b26e6". This request might be from an older or newer deployment.'))).toBe(reload);
    expect(errorMessage(new Error('Server Action "933cacb07d" was not found on the server.'))).toBe(reload);
    expect(errorMessage(new Error("An unexpected response was received from the server."))).toBe(reload);
  });
});
