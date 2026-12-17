/**
 * An error whose message is meant for the person, not the log.
 *
 * In a production build React Flight sends a thrown server-action error to
 * the browser as a `digest` only; Next fills the digest with a hash of the
 * message unless the error already carries one ("respect the original
 * digest", `next/dist/server/app-render/create-error-handler.js`). Putting
 * the message in `digest` is what lets "Image is 601×450; the hero slot needs
 * exactly 600×450." survive `next start`, where `next dev` forwarded it anyway.
 *
 * Only use this for messages that are safe to show: validation, guard reasons,
 * role refusals. Unexpected errors keep the default masking.
 */
export function userError(message: string): Error {
  const err = new Error(message);
  markUserFacing(err);
  return err;
}

/** Stamp an existing error (a subclass instance) the same way. */
export function markUserFacing<T extends Error>(err: T): T {
  (err as T & { digest?: string }).digest = err.message;
  return err;
}
