/**
 * The sentence to show for a caught error.
 *
 * Server actions that throw `userError(...)` carry their message in `digest`
 * because a production build strips `message` (see `server/user-error.ts`).
 * Next's own control-flow errors also use `digest` (`NEXT_REDIRECT`,
 * `NEXT_NOT_FOUND`) and hashed digests are plain numbers, so those fall
 * through to the message.
 */
/** After a redeploy or rebuild, an open tab calls server actions by ids the server no longer has. */
const STALE_PAGE = /Failed to find Server Action|Server Action "[^"]*" was not found|unexpected response was received from the server/;
const RELOAD = "This page is from an older version of the app. Reload the page (Ctrl+Shift+R or Cmd+Shift+R), then try again.";

export function errorMessage(e: unknown): string {
  const raw = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  if (STALE_PAGE.test(raw)) return RELOAD;
  if (e && typeof e === "object") {
    const digest = (e as { digest?: unknown }).digest;
    if (typeof digest === "string" && digest && !/^NEXT_/.test(digest) && !/^\d+$/.test(digest))
      return digest.split("@")[0] || digest;
    const message = (e as { message?: unknown }).message;
    if (typeof message === "string" && message && !/Server Components render/.test(message)) return message;
  }
  if (typeof e === "string" && e) return e;
  return "Something went wrong. Try again, and if it repeats, tell an admin.";
}
