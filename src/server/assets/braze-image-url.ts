import sharp from "sharp";
import { userError } from "@/server/user-error";

/**
 * Hosts that serve Braze media library images. A pasted address is fetched by
 * the server, so only these are reached: anything else could point the server
 * at the internal network. A host matches itself and its subdomains.
 */
/** Where the team's email images live: Braze's media library (UAT and production alike) and Nord's own image CDN. */
export const BRAZE_IMAGE_HOSTS = ["braze-images.com", "appboy-images.com", "cdn.braze.eu", "sb.nordcdn.com"] as const;

const MIMES = ["image/png", "image/jpeg", "image/gif"] as const;
export type BrazeImageMime = (typeof MIMES)[number];
const FORMAT_MIME: Record<string, BrazeImageMime> = { png: "image/png", jpeg: "image/jpeg", gif: "image/gif" };

const TIMEOUT_MS = 10_000;
const MAX_HOPS = 3;

export type BrazeImage = { url: string; bytes: Buffer; mime: BrazeImageMime };

const allowedHost = (host: string) => BRAZE_IMAGE_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));

/** The address as typed, if it is https on an allowed image host; a refusal otherwise. */
export function brazeImageUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw userError("That is not a web address. Paste the image's address from the Braze media library.");
  }
  if (url.protocol !== "https:") throw userError("The Braze image address must start with https://.");
  if (url.username || url.password || url.port || !allowedHost(url.hostname))
    throw userError(`${url.hostname} is not an image host the emails use. Paste an address from the Braze media library or Nord's image CDN (${BRAZE_IMAGE_HOSTS.join(", ")}).`);
  return url;
}

/**
 * Downloads an image from the Braze media library: https on a Braze host at
 * every hop, at most `maxBytes`, and a PNG, JPEG or GIF by its bytes as well
 * as its header.
 */
export async function fetchBrazeImage(raw: string, maxBytes: number): Promise<BrazeImage> {
  let url = brazeImageUrl(raw);
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let res: Response;
  for (let hop = 0; ; hop++) {
    try {
      res = await fetch(url, { redirect: "manual", signal });
    } catch (e) {
      const timedOut = (e as Error).name === "TimeoutError" || (e as Error).name === "AbortError";
      throw userError(timedOut ? "Braze did not send the image within 10 seconds. Try again." : "The image could not be fetched from Braze.");
    }
    if (res.status < 300 || res.status >= 400) break;
    const next = res.headers.get("location");
    if (!next || hop >= MAX_HOPS) throw userError("The address keeps redirecting. Paste the image's final address.");
    url = brazeImageUrl(new URL(next, url).toString());
  }
  if (!res.ok) throw userError(`Braze answered ${res.status} for that address. Check it opens in a browser.`);

  const declared = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (!(MIMES as readonly string[]).includes(declared))
    throw userError(`That address is ${declared || "not an image"}. A PNG, JPEG or GIF is needed.`);
  const tooBig = () => userError(`The image is over ${Math.round(maxBytes / 1000)} KB, the most this slot takes.`);
  if (Number(res.headers.get("content-length") ?? 0) > maxBytes) throw tooBig();

  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = res.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw tooBig();
    }
    chunks.push(value);
  }
  const bytes = Buffer.concat(chunks);

  const format = await sharp(bytes)
    .metadata()
    .then((meta) => meta.format, () => undefined);
  const mime = format ? FORMAT_MIME[format] : undefined;
  if (!mime) throw userError("The address does not hold a PNG, JPEG or GIF image.");
  return { url: url.toString(), bytes, mime };
}
