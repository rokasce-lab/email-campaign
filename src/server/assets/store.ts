import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { DATA_DIR } from "@/server/db";

/**
 * Storage adapter.
 *
 * Phase 1 writes to the persistent volume because whether an S3 bucket is
 * reachable from the deployment platform is still an open question (gate G2).
 * Every write goes through this interface, so adding
 * an S3 driver later is a config change rather than a refactor.
 *
 * Note what the volume cannot do: serve production email images. Mail clients
 * fetch from the open internet, so images still need a public host — see the
 * export's image manifest.
 */
export interface StorageDriver {
  put(key: string, bytes: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
}

const ASSET_ROOT = path.join(DATA_DIR, "assets");

/**
 * The AI request/response archive lives in its own root, not under `assets`.
 *
 * `ai_generations.request_s3_key` is an audit trail; uploaded media is
 * operational data with a different lifecycle. Someone pruning stale campaign
 * images should not have to know that deleting the wrong directory destroys the
 * record of what was sent to a model.
 */
const AI_ROOT = path.join(DATA_DIR, "ai");

/** Resolves a key under a root, refusing anything that escapes it. */
function resolveUnder(root: string, key: string): string {
  const full = path.resolve(path.join(root, key));
  const base = path.resolve(root);
  if (full !== base && !full.startsWith(base + path.sep))
    throw new Error(`Illegal storage key: ${key}`);
  return full;
}

export function assetPath(key: string): string {
  return resolveUnder(ASSET_ROOT, key);
}

export function aiArchivePath(key: string): string {
  return resolveUnder(AI_ROOT, key);
}

function rootedDriver(resolver: (key: string) => string): StorageDriver {
  return {
    async put(key, bytes) {
      const full = resolver(key);
      await fs.mkdir(path.dirname(full), { recursive: true });
      await fs.writeFile(full, bytes);
    },
    async get(key) {
      return fs.readFile(resolver(key));
    },
    async delete(key) {
      await fs.rm(resolver(key), { force: true });
    },
  };
}

export const localDriver: StorageDriver = rootedDriver(assetPath);

export const storage: StorageDriver = localDriver;

/**
 * Where generation payloads go until gate G2 (is object storage reachable?) is
 * answered. The keys recorded on `ai_generations` are driver-independent, so an
 * S3 driver later is a swap rather than a migration.
 */
export const aiArchive: StorageDriver = rootedDriver(aiArchivePath);

/**
 * Where a file sits under the campaign's folder, by what it is for.
 * Uploads stay at the root (existing keys keep resolving); references the
 * brief collects and images a model produced each get their own folder, so
 * "what did we show the model" and "what did the model make" are two `ls`.
 */
export type StorageFolder = "uploads" | "references" | "generated";

/** Content-hash key so a file is never overwritten in place. */
export function storageKey(
  campaignSlug: string,
  filename: string,
  bytes: Buffer,
  folder: StorageFolder = "uploads",
): string {
  const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 12);
  const dir = folder === "uploads" ? campaignSlug : `${campaignSlug}/${folder}`;
  return `${dir}/${hash}-${filename}`;
}

/** Kinds a campaign can hold several of; their filenames carry the slot label. */
const REPEATABLE_KINDS = new Set(["icon", "spot", "other", "newsletter_icon"]);
/** The team names a modal or content card file with "braze" where an email file has "email". */
const APP_IMAGE = /^(modal|card)_/;

function slugify(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

/**
 * The file's name, the way the brand names email assets:
 * `<kind>-email-<campaign>-<quarter>[-<slot>]-<WxH>[-ai].<ext>`, with `braze`
 * for `email` on a modal or content card image. The slot
 * label goes in for kinds a campaign can hold several of, so three bullet
 * icons do not collapse onto one name in the export ZIP and on the CDN.
 */
export function assetFilename(args: {
  asset: { id: string; kind: string; label: string };
  campaign: { slug: string; quarterTag: string | null };
  width: number;
  height: number;
  ext: string;
  ai?: boolean;
}): string {
  const { asset, campaign } = args;
  const slot = REPEATABLE_KINDS.has(asset.kind) ? slugify(asset.label) || asset.id.slice(0, 6) : null;
  return (
    [asset.kind, APP_IMAGE.test(asset.kind) ? "braze" : "email", campaign.slug, campaign.quarterTag ?? "na", slot, `${args.width}x${args.height}${args.ai ? "-ai" : ""}`]
      .filter(Boolean)
      .join("-") + `.${args.ext}`
  );
}
