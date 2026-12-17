/**
 * Image generation behind one interface.
 *
 * Two facts shape this module. The Nexos gateway exposes
 * `POST /v1/images/generations` (GPT Image and Imagen models, always
 * `b64_json` back; docs.nexos.ai/gateway-api/images) — the model is
 * addressed by its display name, suffix included ("GPT Image 2.5 Flare
 * (trusted)"; without "(trusted)" it is a 404), and does not appear
 * in `GET /v1/models` for the key even though it answers. And the endpoint
 * takes no input images — reference pictures cannot be sent as pixels. So
 * references are *described* by the vision-capable text model and folded into
 * the prompt (`describe-references.ts`), and the image model only ever sees
 * text.
 *
 * `AI_IMAGE_PROVIDER` picks the driver:
 *   - `nexos` (default) — the gateway, model from AI_IMAGE_MODEL (default
 *     DEFAULT_NEXOS_IMAGE_MODEL), key from NEXOS_API_KEY. `npm run ai:probe -- --images`
 *     makes one small test image and prints the cost.
 *   - `openai` — the same request shape against api.openai.com with
 *     OPENAI_API_KEY (or AI_IMAGE_BASE_URL for any OpenAI-compatible host).
 *   - `placeholder` — a locally rendered card carrying the prompt, so the whole
 *     flow (prompt → file → version → approval → assembly) can be exercised
 *     with no model at all. Every placeholder is labelled as one, in the file
 *     and in `ai_generations.model`.
 */
import sharp from "sharp";
import { AI_OFF_REASON, IMAGE_PROVIDERS, IMAGE_QUALITIES, aiEnabled, envChoice, EnvError } from "@/server/env";
import { authStyleFor, NEXOS_BASE_URL } from "@/server/ai";

/**
 * The gateway's GPT Image model, by the name it answers to. Probed 2026-12-04:
 * one 1024×1024 image at quality "low" cost $0.0066 and took about 10 s.
 * "GPT Image 2" was withdrawn from the gateway and now answers 404.
 */
export const DEFAULT_NEXOS_IMAGE_MODEL = "GPT Image 2.5 Flare (trusted)";

export type ImageRequest = {
  prompt: string;
  /** The slot's target size; the driver picks the nearest model size and the caller crops. */
  target: { width: number; height: number };
  /** For the placeholder card and for filenames. */
  label: string;
};

export type ImageResult =
  | {
      ok: true;
      bytes: Buffer;
      mime: "image/png" | "image/jpeg" | "image/webp";
      meta: {
        model: string;
        /** What the model reports it actually rendered at, when it says. */
        size: string | null;
        revisedPrompt: string | null;
        costUsdMicros: number | null;
        inputTokens: number | null;
        outputTokens: number | null;
        latencyMs: number;
        /** The response minus the image bytes, for the archive. */
        raw: unknown;
      };
    }
  | { ok: false; error: string; latencyMs: number };

export interface ImageProvider {
  /** Appears in `ai_generations.model`. */
  readonly name: string;
  /** True when a placeholder, so the UI can say so on the version. */
  readonly placeholder: boolean;
  /** Whether references are worth describing — a placeholder ignores them. */
  readonly usesPrompt: boolean;
  generate(request: ImageRequest): Promise<ImageResult>;
}

export type ResolvedImageProvider =
  | { ok: true; provider: ImageProvider }
  | { ok: false; reason: string };

// ---------------------------------------------------------------------------
// Gateway / OpenAI-compatible images endpoint

/** GPT Image sizes; the closest aspect to the slot, then the caller crops. */
function nearestSize(target: { width: number; height: number }): "1024x1024" | "1536x1024" | "1024x1536" {
  const ratio = target.width / target.height;
  if (ratio > 1.15) return "1536x1024";
  if (ratio < 0.87) return "1024x1536";
  return "1024x1024";
}

function imagesEndpointProvider(config: {
  baseURL: string;
  apiKey: string;
  model: string;
  label: string;
  authStyle: "[REDACTED]" | "api-key";
  quality: string;
}): ImageProvider {
  return {
    name: `${config.label}:${config.model}`,
    placeholder: false,
    usesPrompt: true,
    async generate(request) {
      const started = Date.now();
      const body = {
        model: config.model,
        prompt: request.prompt,
        n: 1,
        size: nearestSize(request.target),
        quality: config.quality,
      };
      let response: Response;
      try {
        response = await fetch(`${config.baseURL.replace(/\/$/, "")}/v1/images/generations`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(config.authStyle === "bearer"
              ? { authorization: `[REDACTED]` }
              : { "x-api-key": config.apiKey }),
          },
          body: JSON.stringify(body),
        });
      } catch (e) {
        return { ok: false, error: `Could not reach ${config.baseURL}: ${(e as Error).message}`, latencyMs: Date.now() - started };
      }
      const text = await response.text();
      let json: Record<string, unknown> = {};
      try {
        json = JSON.parse(text) as Record<string, unknown>;
      } catch {
        return { ok: false, error: `HTTP ${response.status}: ${text.slice(0, 300)}`, latencyMs: Date.now() - started };
      }
      if (!response.ok) {
        const err = (json.error as { message?: string } | undefined)?.message ?? text.slice(0, 300);
        return { ok: false, error: `HTTP ${response.status}: ${err}`, latencyMs: Date.now() - started };
      }
      const data = (json.data as Array<{ b64_json?: string; url?: string; revised_prompt?: string }> | undefined)?.[0];
      if (!data?.b64_json) {
        // DALL·E can answer with a URL; fetch it so storage always holds bytes.
        if (data?.url) {
          try {
            const r = await fetch(data.url);
            const buf = Buffer.from(await r.arrayBuffer());
            return {
              ok: true,
              bytes: buf,
              mime: (r.headers.get("content-type") as ImageResult extends { mime: infer M } ? M : never) ?? "image/png",
              meta: { model: config.model, size: body.size, revisedPrompt: data.revised_prompt ?? null, costUsdMicros: costOf(json), ...tokensOf(json), latencyMs: Date.now() - started, raw: stripImages(json) },
            };
          } catch (e) {
            return { ok: false, error: `The model returned a URL that could not be fetched: ${(e as Error).message}`, latencyMs: Date.now() - started };
          }
        }
        return { ok: false, error: "The response carried no image.", latencyMs: Date.now() - started };
      }
      const bytes = Buffer.from(data.b64_json, "base64");
      const format = String(json.output_format ?? "png").toLowerCase();
      return {
        ok: true,
        bytes,
        mime: format === "jpeg" || format === "jpg" ? "image/jpeg" : format === "webp" ? "image/webp" : "image/png",
        meta: {
          model: config.model,
          size: typeof json.size === "string" ? json.size : body.size,
          revisedPrompt: data.revised_prompt ?? null,
          costUsdMicros: costOf(json),
          ...tokensOf(json),
          latencyMs: Date.now() - started,
          raw: stripImages(json),
        },
      };
    },
  };
}

function tokensOf(json: Record<string, unknown>): { inputTokens: number | null; outputTokens: number | null } {
  const usage = json.usage as { input_tokens?: number; output_tokens?: number } | undefined;
  return {
    inputTokens: typeof usage?.input_tokens === "number" ? usage.input_tokens : null,
    outputTokens: typeof usage?.output_tokens === "number" ? usage.output_tokens : null,
  };
}

/** Nexos reports `usage.nexos_credits_cost` in dollars; nothing else is trusted. */
function costOf(json: Record<string, unknown>): number | null {
  const usage = json.usage as { nexos_credits_cost?: number | string } | undefined;
  const raw = usage?.nexos_credits_cost;
  const n = typeof raw === "string" ? Number(raw) : raw;
  return typeof n === "number" && Number.isFinite(n) ? Math.round(n * 1_000_000) : null;
}

function stripImages(json: Record<string, unknown>): unknown {
  const data = Array.isArray(json.data)
    ? (json.data as Array<Record<string, unknown>>).map((d) => ({ ...d, b64_json: d.b64_json ? `<${String(d.b64_json).length} base64 chars>` : undefined }))
    : json.data;
  return { ...json, data };
}

// ---------------------------------------------------------------------------
// Placeholder

/** A card that says what it is. Never mistaken for a real visual. */
export function placeholderProvider(): ImageProvider {
  return {
    name: "placeholder",
    placeholder: true,
    usesPrompt: false,
    async generate(request) {
      const started = Date.now();
      const { width, height } = request.target;
      const w = Math.max(width, 320);
      const h = Math.max(height, 240);
      const lines = wrap(request.prompt, 44).slice(0, 6);
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1b3a4b"/><stop offset="1" stop-color="#3e7c8a"/></linearGradient></defs>
  <rect width="${w}" height="${h}" fill="url(#g)"/>
  <rect x="16" y="16" width="${w - 32}" height="${h - 32}" fill="none" stroke="#ffffff" stroke-opacity="0.35" stroke-dasharray="8 6"/>
  <text x="32" y="56" font-family="Helvetica, Arial, sans-serif" font-size="22" font-weight="700" fill="#ffffff">PLACEHOLDER · ${escapeXml(request.label)}</text>
  <text x="32" y="82" font-family="Helvetica, Arial, sans-serif" font-size="13" fill="#ffffff" fill-opacity="0.8">No image model is configured. This card stands in for the generated visual.</text>
  ${lines.map((l, i) => `<text x="32" y="${120 + i * 22}" font-family="Helvetica, Arial, sans-serif" font-size="15" fill="#ffffff" fill-opacity="0.92">${escapeXml(l)}</text>`).join("\n  ")}
  <text x="32" y="${h - 28}" font-family="Helvetica, Arial, sans-serif" font-size="12" fill="#ffffff" fill-opacity="0.7">${width}×${height}</text>
</svg>`;
      const bytes = await sharp(Buffer.from(svg)).png().toBuffer();
      return {
        ok: true,
        bytes,
        mime: "image/png",
        meta: { model: "placeholder", size: `${w}x${h}`, revisedPrompt: null, costUsdMicros: 0, inputTokens: null, outputTokens: null, latencyMs: Date.now() - started, raw: { placeholder: true } },
      };
    },
  };
}

function wrap(text: string, max: number): string[] {
  const out: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    if (!word) continue;
    if ((line + " " + word).trim().length > max) {
      if (line) out.push(line);
      line = word;
    } else line = (line + " " + word).trim();
  }
  if (line) out.push(line);
  return out;
}

function escapeXml(s: string): string {
  return s.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c] as string);
}

// ---------------------------------------------------------------------------
// Resolution

function resolve(): ResolvedImageProvider {
  try {
    return resolveOrThrow();
  } catch (e) {
    if (e instanceof EnvError) return { ok: false, reason: e.message };
    throw e;
  }
}

function resolveOrThrow(): ResolvedImageProvider {
  const target = envChoice("AI_IMAGE_PROVIDER", IMAGE_PROVIDERS, "nexos");
  if (target === "placeholder") return { ok: true, provider: placeholderProvider() };
  if (target === "off") return { ok: false, reason: "Image generation is switched off (AI_IMAGE_PROVIDER=off)." };

  const model = process.env.AI_IMAGE_MODEL?.trim();
  const quality = envChoice("AI_IMAGE_QUALITY", IMAGE_QUALITIES, "medium");

  if (target === "openai") {
    const key = process.env.OPENAI_API_KEY?.trim();
    if (!key) return { ok: false, reason: "OPENAI_API_KEY is not set." };
    return {
      ok: true,
      provider: imagesEndpointProvider({
        baseURL: process.env.AI_IMAGE_BASE_URL?.trim() || "https://api.openai.com",
        apiKey: key,
        model: model ?? "gpt-image-1",
        label: "openai",
        authStyle: "[REDACTED]",
        quality,
      }),
    };
  }

  if (!aiEnabled()) return { ok: false, reason: AI_OFF_REASON };
  const key = process.env.NEXOS_API_KEY ?? process.env.ANTHROPIC_API_KEY;
  if (!key) return { ok: false, reason: "NEXOS_API_KEY is not set." };
  return {
    ok: true,
    provider: imagesEndpointProvider({
      baseURL: process.env.AI_IMAGE_BASE_URL?.trim() || process.env.AI_BASE_URL?.trim() || NEXOS_BASE_URL,
      apiKey: key,
      model: model ?? DEFAULT_NEXOS_IMAGE_MODEL,
      label: "nexos",
      authStyle: authStyleFor(key, process.env.AI_AUTH_STYLE),
      quality,
    }),
  };
}

let cached: ResolvedImageProvider | null = null;
let override: ImageProvider | null = null;

export function imageProvider(): ResolvedImageProvider {
  if (override) return { ok: true, provider: override };
  cached ??= resolve();
  return cached;
}

export function imageProviderStatus(): {
  available: boolean;
  reason: string | null;
  model: string | null;
  placeholder: boolean;
} {
  const r = imageProvider();
  return r.ok
    ? { available: true, reason: null, model: r.provider.name, placeholder: r.provider.placeholder }
    : { available: false, reason: r.reason, model: null, placeholder: false };
}

/** Test seam, same shape as the copy provider's. */
export function __setImageProviderForTests(provider: ImageProvider | null): void {
  override = provider;
  cached = null;
}
