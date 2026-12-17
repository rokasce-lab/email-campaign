#!/usr/bin/env tsx
/**
 * Gateway capability probe — the verification step for gate G3.
 *
 * The driver depends on things the Anthropic API offers and a gateway in the
 * middle may or may not forward: a machine-enforced output schema, prompt
 * caching on a stable system prefix, adaptive thinking, and refusals arriving
 * as `stop_reason` rather than an exception. Documentation is not evidence, so
 * this asks the endpoint itself and prints which rung of the driver's output
 * ladder will actually carry traffic.
 *
 *   npm run ai:probe             # the default config: Nexos, Claude Opus 5
 *   npm run ai:probe -- --list   # what else this key can see
 *   npm run ai:probe -- --images # image models, and one small test image
 *
 * With no AI_MODEL it probes exactly what the app would resolve to, so a clean
 * run is evidence about the deployment rather than about some other model.
 *
 * It imports the real schemas rather than toy ones. A probe that passes on a
 * hand-written two-field schema while the driver's ~12 KB contract is rejected
 * is worse than no probe. Nothing here writes to the database; it costs a few
 * cents.
 */
import Anthropic from "@anthropic-ai/sdk";
import { AI_PROVIDERS, envChoice } from "@/server/env";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { copyDraftPackage } from "@/lib/schemas/copy-draft";
import { DEFAULT_NEXOS_MODEL } from "@/server/ai/anthropic";
import {
  extractJson,
  SHAPE_NOTE,
  TOOL_INPUT_SCHEMA,
  TOOL_NAME,
} from "@/server/ai/anthropic-wire";
import type { OutputMode } from "@/server/ai/anthropic-ladder";
import { authStyleFor, NEXOS_BASE_URL } from "@/server/ai";
import { DEFAULT_NEXOS_IMAGE_MODEL } from "@/server/ai/visuals/provider";

/** Discovery, rather than verification: list the models and stop. */
const listOnly = process.argv.slice(2).includes("--list");
/** The image path: list image-capable models, generate one small image, price it. */
const imagesOnly = process.argv.slice(2).includes("--images");
const provider = envChoice("AI_PROVIDER", AI_PROVIDERS, "nexos");
const apiKey =
  provider === "nexos"
    ? (process.env.NEXOS_API_KEY ?? process.env.ANTHROPIC_API_KEY)
    : process.env.ANTHROPIC_API_KEY;
const baseURL =
  process.env.AI_BASE_URL ?? (provider === "nexos" ? NEXOS_BASE_URL : undefined);
const model =
  process.env.AI_MODEL?.trim() ||
  (provider === "nexos" ? DEFAULT_NEXOS_MODEL : "claude-opus-5");

if (!apiKey) {
  console.error(
    provider === "nexos"
      ? "NEXOS_API_KEY is not set."
      : "ANTHROPIC_API_KEY is not set.",
  );
  process.exit(1);
}
const style = authStyleFor(apiKey, process.env.AI_AUTH_STYLE);
const client = new Anthropic({
  ...(style === "bearer" ? { apiKey: null, authToken: apiKey } : { apiKey }),
  ...(baseURL ? { baseURL } : {}),
});

/**
 * `--list` answers the only question the caller cannot answer locally: which
 * models this key can see, and under which names. Only the gateway knows them.
 */
if (listOnly) {
  await listModels(false);
  console.log(
    '\nProbe one:\n  AI_MODEL="<id or nexos_model_id from above>" npm run ai:probe\n' +
      "Unset, the app and this probe both use Claude Opus 5 " +
      `(${DEFAULT_NEXOS_MODEL}).`,
  );
  process.exit(0);
}

console.log(
  `probing ${provider} · ${baseURL ?? "api.anthropic.com"} · ${model}\n` +
    `auth: ${style === "bearer" ? "Authorization: Bearer" : "x-api-key"}\n`,
);

const results: Array<{ name: string; ok: boolean; note?: string }> = [];
const record = (name: string, ok: boolean, note?: string) => {
  results.push({ name, ok, note });
  console.log(`${ok ? "  ok  " : " FAIL "} ${name}${note ? ` — ${note}` : ""}`);
};

/**
 * The models this key can see. AI_MODEL takes either column — `id` is the
 * console display name, `nexos_model_id` the stable id behind it, and the
 * gateway resolves both; `timeout_ms` matters because a low per-model timeout
 * is what would break the driver's non-streaming max_tokens: 16000 call — the
 * token count is not the constraint.
 */
async function listModels(asCheck: boolean): Promise<void> {
  try {
    const list = await client.models.list();
    if (asCheck) record("model list", true, `${list.data.length} available`);
    console.log(
      `\n       ${list.data.length} model(s). Copy either id into AI_MODEL.\n`,
    );
    for (const entry of list.data.slice(0, 60)) {
      const row = entry as unknown as Record<string, unknown>;
      const bits = [
        `id=${JSON.stringify(row.id ?? row.display_name)}`,
        row.nexos_model_id ? `nexos_model_id=${row.nexos_model_id}` : null,
        row.name && row.name !== row.id
          ? `name=${JSON.stringify(row.name)}`
          : null,
        row.context_length ? `ctx=${row.context_length}` : null,
        row.max_tokens ? `max_out=${row.max_tokens}` : null,
        row.timeout_ms ? `timeout_ms=${row.timeout_ms}` : null,
        row.stream_timeout_ms
          ? `stream_timeout_ms=${row.stream_timeout_ms}`
          : null,
      ].filter(Boolean);
      console.log(`         ${bits.join("  ")}`);
    }
  } catch (error) {
    if (asCheck) record("model list", false, describe(error));
    else console.error(`  could not list models — ${describe(error)}`);
  }
}

/**
 * Image generation, asked of the endpoint itself.
 *
 * `GET /v1/models` omits the image models even when they answer, so this reads
 * `/v1/models/all` for the ones whose endpoints include `image_generation`,
 * then makes one 1024×1024 image at quality "low" with AI_IMAGE_MODEL (default
 * DEFAULT_NEXOS_IMAGE_MODEL) and prints latency, bytes and the gateway's own cost figure.
 * A few cents.
 */
async function probeImages(): Promise<void> {
  const base = (baseURL ?? NEXOS_BASE_URL).replace(/\/$/, "");
  const headers = {
    "content-type": "application/json",
    ...(style === "bearer" ? { authorization: `[REDACTED]` } : { "x-api-key": apiKey as string }),
  };
  try {
    const all = await fetch(`${base}/v1/models/all`, { headers });
    const json = (await all.json()) as { data?: Array<Record<string, unknown>> };
    const imageModels = (json.data ?? []).filter((m) =>
      Array.isArray(m.endpoints) && (m.endpoints as string[]).includes("image_generation"),
    );
    console.log(`\n       ${imageModels.length} image-capable model(s) in /v1/models/all. AI_IMAGE_MODEL takes the name.\n`);
    for (const m of imageModels) {
      const pricing = m.pricing as { output_cost_per_token?: string } | null;
      console.log(
        `         name=${JSON.stringify(m.name)}  developer=${m.developer ?? "?"}  region=${m.region || "?"}` +
          (pricing?.output_cost_per_token ? `  out/token=$${pricing.output_cost_per_token}` : ""),
      );
    }
  } catch (error) {
    console.error(`  could not list /v1/models/all — ${describe(error)}`);
  }

  const imageModel = process.env.AI_IMAGE_MODEL?.trim() || DEFAULT_NEXOS_IMAGE_MODEL;
  const started = Date.now();
  try {
    const r = await fetch(`${base}/v1/images/generations`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: imageModel,
        prompt: "A smooth walnut side table in a dim room, one small warm lamp, deep blue wall, no text, no people.",
        n: 1,
        size: "1024x1024",
        quality: "low",
      }),
    });
    const text = await r.text();
    const json = JSON.parse(text) as Record<string, unknown>;
    if (!r.ok) {
      record(`image generation (${imageModel})`, false, `HTTP ${r.status}: ${JSON.stringify(json.error ?? text.slice(0, 200))}`);
      return;
    }
    const data = (json.data as Array<{ b64_json?: string }> | undefined)?.[0];
    const bytes = data?.b64_json ? Buffer.from(data.b64_json, "base64").byteLength : 0;
    const usage = json.usage as { nexos_credits_cost?: number } | undefined;
    record(
      `image generation (${imageModel})`,
      bytes > 0,
      `${Date.now() - started} ms, ${(bytes / 1024).toFixed(0)} KB, size=${json.size ?? "?"}, cost=$${usage?.nexos_credits_cost ?? "?"}`,
    );
  } catch (error) {
    record(`image generation (${imageModel})`, false, describe(error));
  }
}

if (imagesOnly) {
  await probeImages();
  const failedImages = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failedImages.length}/${results.length} checks passed.`);
  process.exit(failedImages.length ? 1 : 0);
}

/** The rungs proven to work, in the driver's own order of preference. */
const working = new Set<OutputMode>();

const system = [
  {
    type: "text" as const,
    text: "You are a capability probe. Answer exactly as instructed.",
  },
];

/** Small but real: one variant, one channel, so a rung is tested cheaply. */
const MINIMAL_TASK = `Produce a copy package with exactly one variant.

variantKey: "A". One item: channel "email", sequence "main".
Use only these values, verbatim: price "$0.99/month", coupon code "PROBE1",
url key "url_primary", disclaimerId "disc-probe-v1".
Keep every string short. This is a capability probe, not real copy.`;

/* 1. Does a plain call work at all? Establishes key, auth header, host, model. */
try {
  const { data, response } = await client.messages
    .create({
      model,
      max_tokens: 64,
      messages: [{ role: "user", content: "Reply with the single word: ready" }],
    })
    .withResponse();

  const text = data.content.find((b) => b.type === "text")?.text?.trim();
  record("plain completion", true, `replied ${JSON.stringify(text)}`);

  // Printed verbatim because the cost field is gateway-specific: the driver
  // records whatever is here rather than assuming a name for it.
  console.log(`\n       usage: ${JSON.stringify(data.usage)}`);
  console.log(`       stop_reason: ${JSON.stringify(data.stop_reason)}`);
  console.log(`       model echoed back: ${JSON.stringify(data.model)}`);
  const headers = [...response.headers.entries()]
    .filter(([k]) => !/^(date|content-|connection|transfer|alt-svc|server)/.test(k))
    .map(([k, v]) => `${k}: ${v}`);
  console.log(`       response headers:\n${headers.map((h) => `         ${h}`).join("\n")}\n`);
} catch (error) {
  record("plain completion", false, describe(error));
  console.log(
    "\nNothing else can be trusted until this passes. Check the key, the auth style\n(AI_AUTH_STYLE=bearer|api-key), the base URL, and the model display name in the\ngateway console.",
  );
  process.exit(1);
}

/* 2. Rung 1 — output_config.format, with the driver's real schema. */
try {
  const r = await client.messages.create({
    model,
    max_tokens: 16000,
    thinking: { type: "adaptive" },
    output_config: { effort: "high", format: zodOutputFormat(copyDraftPackage) },
    system,
    messages: [
      { role: "user", content: `${MINIMAL_TASK}\n\n## Shape\n${SHAPE_NOTE}` },
    ],
  });
  const parsed = parseAgainstSchema(r);
  if (parsed.ok) working.add("structured");
  record("rung 1 · output_config.format (real schema)", parsed.ok, parsed.note);
} catch (error) {
  record("rung 1 · output_config.format (real schema)", false, describe(error));
}

/* 3. Rung 2 — forced tool use, with the driver's real input schema. */
for (const strict of [false, true]) {
  const label = `rung 2 · forced tool_choice${strict ? " + strict" : ""}`;
  try {
    const r = await client.messages.create({
      model,
      max_tokens: 16000,
      thinking: { type: "adaptive" },
      output_config: { effort: "high" },
      system,
      messages: [{ role: "user", content: MINIMAL_TASK }],
      tools: [
        {
          name: TOOL_NAME,
          description: "Return the complete copy package. Call this exactly once.",
          input_schema: TOOL_INPUT_SCHEMA,
          ...(strict ? { strict: true } : {}),
        },
      ],
      tool_choice: { type: "tool", name: TOOL_NAME },
    });

    const call = r.content.find(
      (b): b is Anthropic.ToolUseBlock =>
        b.type === "tool_use" && b.name === TOOL_NAME,
    );
    const outcome = call
      ? verdict(call.input)
      : { ok: false, note: "the model answered without calling the tool" };
    if (outcome.ok && !strict) working.add("tooluse");
    record(label, outcome.ok, outcome.note);
  } catch (error) {
    record(label, false, describe(error));
  }
}

/* 4. Adaptive thinking on its own, so a rung failure can be attributed. */
try {
  await client.messages.create({
    model,
    max_tokens: 2048,
    thinking: { type: "adaptive" },
    output_config: { effort: "low" },
    messages: [{ role: "user", content: "What is 17 * 23? Answer only." }],
  });
  record("thinking: adaptive + effort", true);
} catch (error) {
  record("thinking: adaptive + effort", false, describe(error));
  console.log(
    "      → every rung except `degraded` sends this; a failure here explains them all",
  );
}

/* 5. Prompt caching. Two identical calls; the second should read from cache. */
try {
  const prefix = "You are a probe. ".repeat(400); // long enough to be cacheable
  const call = () =>
    client.messages.create({
      model,
      max_tokens: 16,
      system: [
        { type: "text", text: prefix, cache_control: { type: "ephemeral" } },
      ],
      messages: [{ role: "user", content: "Say ok." }],
    });

  const first = await call();
  const second = await call();
  const read = second.usage?.cache_read_input_tokens ?? 0;
  const written =
    first.usage?.cache_creation_input_tokens ??
    first.usage?.cache_creation?.ephemeral_5m_input_tokens ??
    0;
  record(
    "prompt caching (cache_control)",
    read > 0,
    read > 0
      ? `${read} tokens read from cache`
      : `wrote ${written}, read 0 — the gateway may strip cache_control`,
  );
} catch (error) {
  record("prompt caching (cache_control)", false, describe(error));
}

/* 6. Which models does this key actually see, and with what limits? */
await listModels(true);

/* ------------------------------------------------------------------ verdict */

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);

const rung: OutputMode = working.has("structured")
  ? "structured"
  : working.has("tooluse")
    ? "tooluse"
    : "degraded";

console.log(
  `\nVERDICT: the driver will generate in "${rung}" mode.\n` +
    {
      structured:
        "  The strongest rung. The model is held to the schema by the endpoint.",
      tooluse:
        "  output_config.format did not survive the hop, but the tool schema did —\n  the package is still machine-checked. Set AI_OUTPUT_MODE=tooluse to skip\n  rediscovering this on the first generation after each restart.",
      "tooluse-auto": "",
      degraded:
        "  No schema-enforcing rung worked. Generation still functions: the shape is\n  stated in the prompt and validated with Zod afterwards, so malformed output\n  is rejected rather than stored — but expect more rejected attempts.",
    }[rung],
);

console.log(
  "\nRecord this output in docs/RUNBOOK.md under \"The Nexos gateway\": the answer\nis a property of the key, not of the code.",
);

/* ------------------------------------------------------------------ pieces */

function parseAgainstSchema(response: Anthropic.Message): {
  ok: boolean;
  note: string;
} {
  const text = response.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");

  // extractJson, not JSON.parse: the driver tolerates a fence, so the probe has
  // to as well or it will report a rung the driver would have accepted as dead.
  const json = extractJson(text);
  if (json === null)
    return {
      ok: false,
      note: `the response was not JSON at all. First 200 chars: ${JSON.stringify(text.slice(0, 200))}`,
    };
  const out = verdict(json);
  // A fence means the endpoint took output_config.format and ignored it: real
  // constrained decoding cannot emit one.
  if (text.trimStart().startsWith("```"))
    return {
      ok: out.ok,
      note: `${out.note} — NOTE the response was fenced, so the endpoint accepted output_config.format and ignored it rather than enforcing it`,
    };
  return out;
}

/** Zod's own reasons, which are the only actionable ones. */
function verdict(json: unknown): { ok: boolean; note: string } {
  const parsed = copyDraftPackage.safeParse(json);
  if (parsed.success) return { ok: true, note: "returned a schema-valid package" };
  return {
    ok: false,
    note: `did not match copyDraftPackage: ${parsed.error.issues
      .slice(0, 6)
      .map((i) => `${i.path.join(".") || "(root)"} ${i.message}`)
      .join("; ")}`,
  };
}

function describe(error: unknown): string {
  const e = error as { status?: number; message?: string };
  const status = e?.status ? `HTTP ${e.status}: ` : "";
  return `${status}${e?.message ?? String(error)}`.slice(0, 300);
}
