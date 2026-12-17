import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import {
  copyDraftPackage,
  type CopyDraftPackage,
} from "@/lib/schemas/copy-draft";
import { buildSystemPrompt, buildUserMessage } from "./prompt";
import type { DriverConfig } from "./anthropic";
import type { OutputMode } from "./anthropic-ladder";
import {
  buildExemplarBlock,
  extractJson,
  SCHEMA_SKETCH,
  SHAPE_NOTE,
  TOOL_INPUT_SCHEMA,
  TOOL_NAME,
} from "./anthropic-wire";
import type { GenerateRequest } from "./provider";

/**
 * One attempt per rung of the output ladder: the API call each rung makes and
 * how its reply is read. Every runner returns an Attempt instead of throwing,
 * so the driver decides what a decline, a refusal and an error mean.
 */

/**
 * A 400 naming a parameter the gateway will not forward. Read against the API's
 * own message only: the SDK's error text also carries the error type, and
 * "invalid_request_error" is on every 400, "prompt is too long" included.
 */
const REJECTED_PARAM =
  /output_config|thinking|effort|tool_choice|strict|format|unknown|unsupported|not supported|not permitted|disallowed|structured_output/i;

/** The API's own message, or for a gateway with its own error shape, the raw text without the error type. */
const refusalText = (error: InstanceType<typeof Anthropic.APIError>): string => {
  const body = error.error as { error?: { message?: unknown }; message?: unknown } | undefined;
  const message = body?.error?.message ?? body?.message;
  return typeof message === "string" ? message : error.message.replace(/invalid_request_error/gi, "");
};

/** What one rung of the ladder came back with. */
type Attempt =
  | { kind: "ok"; pkg: CopyDraftPackage; response: Anthropic.Message }
  | { kind: "refusal"; response: Anthropic.Message }
  // A declined rung still made a billable call, so it carries its usage: a
  // metering column that silently omits the ladder's wasted attempts
  // under-reports real spend, which is the one thing it exists to get right.
  | { kind: "declined"; note: string; usage?: Anthropic.Usage }
  | { kind: "error"; detail: string };

export const RUNNERS: Record<
  OutputMode,
  (
    client: Anthropic,
    config: DriverConfig,
    request: GenerateRequest,
  ) => Promise<Attempt>
> = {
  structured: (client, config, request) =>
    run(client, config, request, {
      thinking: { type: "adaptive" },
      output_config: { effort: "high", format: zodOutputFormat(copyDraftPackage) },
    }),
  tooluse: (client, config, request) =>
    runTool(client, config, request, { type: "tool", name: TOOL_NAME }),
  "tooluse-auto": (client, config, request) =>
    runTool(client, config, request, { type: "auto" }),
  degraded: (client, config, request) => degraded(client, config, request),
};

/** System blocks: stable per deployment, then stable per workstream, then cached. */
function systemBlocks(request: GenerateRequest): Anthropic.TextBlockParam[] {
  return [
    { type: "text", text: buildSystemPrompt(request) },
    {
      type: "text",
      text: buildExemplarBlock(request),
      // Last stable block — everything before it caches. Nothing that varies
      // per request may appear at or above this line.
      cache_control: { type: "ephemeral" },
    },
  ];
}

/** Structured-output rung: the JSON arrives as text, validated with the same contract. */
async function run(
  client: Anthropic,
  config: DriverConfig,
  request: GenerateRequest,
  extra: Partial<Anthropic.MessageCreateParamsNonStreaming>,
): Promise<Attempt> {
  try {
    const response = await client.messages.create({
      model: config.model,
      max_tokens: 16000,
      system: systemBlocks(request),
      messages: [
        {
          role: "user",
          content: `${buildUserMessage(request)}\n\n## Shape\n${SHAPE_NOTE}`,
        },
      ],
      ...extra,
    });

    if (response.stop_reason === "refusal") return { kind: "refusal", response };
    return fromText(response);
  } catch (error) {
    return classify(error);
  }
}

/**
 * Tool-use rung. `tool_choice: {type: "tool"}` is the constraint; if the
 * gateway or a Vertex-backed model rejects forcing it, the `auto` variant keeps
 * the `input_schema` contract and names the tool in the prompt instead.
 */
async function runTool(
  client: Anthropic,
  config: DriverConfig,
  request: GenerateRequest,
  toolChoice: Anthropic.ToolChoice,
): Promise<Attempt> {
  const instruction =
    toolChoice.type === "auto"
      ? `\n\n## How to answer\nCall the \`${TOOL_NAME}\` tool exactly once with the whole package. Do not reply with prose.\n\n${SHAPE_NOTE}`
      : `\n\n## Shape\n${SHAPE_NOTE}`;

  try {
    const response = await client.messages.create({
      model: config.model,
      max_tokens: 16000,
      thinking: { type: "adaptive" },
      output_config: { effort: "high" },
      system: systemBlocks(request),
      messages: [
        { role: "user", content: `${buildUserMessage(request)}${instruction}` },
      ],
      tools: [
        {
          name: TOOL_NAME,
          description: `Return the complete copy package for this campaign. Call this exactly once.\n\n${SHAPE_NOTE}`,
          input_schema: TOOL_INPUT_SCHEMA,
        },
      ],
      tool_choice: toolChoice,
    });

    if (response.stop_reason === "refusal") return { kind: "refusal", response };

    const call = response.content.find(
      (b): b is Anthropic.ToolUseBlock =>
        b.type === "tool_use" && b.name === TOOL_NAME,
    );
    if (!call)
      return {
        kind: "declined",
        note: `the model answered without calling ${TOOL_NAME}`,
        usage: response.usage,
      };

    const parsed = copyDraftPackage.safeParse(call.input);
    if (!parsed.success)
      return {
        kind: "declined",
        note: issues(parsed.error),
        usage: response.usage,
      };

    return { kind: "ok", pkg: parsed.data, response };
  } catch (error) {
    return classify(error);
  }
}

/**
 * Last rung: a plain completion, the shape stated in the prompt, the response
 * validated with the same Zod contract. Slower and less reliable than a
 * machine-enforced schema, which is why it is last and is reported as such.
 */
async function degraded(
  client: Anthropic,
  config: DriverConfig,
  request: GenerateRequest,
): Promise<Attempt> {
  try {
    const response = await client.messages.create({
      model: config.model,
      max_tokens: 16000,
      system: systemBlocks(request),
      messages: [
        {
          role: "user",
          content: `${buildUserMessage(request)}

## Output format
Reply with a single JSON object and nothing else — no prose, no code fence. It
must match this shape exactly:
${JSON.stringify(SCHEMA_SKETCH, null, 2)}`,
        },
      ],
    });

    if (response.stop_reason === "refusal") return { kind: "refusal", response };
    return fromText(response);
  } catch (error) {
    return classify(error);
  }
}

/** Reads the JSON out of a text response and holds it to the schema. */
function fromText(response: Anthropic.Message): Attempt {
  const text = response.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");

  const json = extractJson(text);
  if (!json)
    return {
      kind: "declined",
      note: "the response was not JSON",
      usage: response.usage,
    };

  const parsed = copyDraftPackage.safeParse(json);
  if (!parsed.success)
    return {
      kind: "declined",
      note: issues(parsed.error),
      usage: response.usage,
    };

  return { kind: "ok", pkg: parsed.data, response };
}

/**
 * A parameter this endpoint will not forward means try the next rung. Anything
 * else — a bad key, an unreachable host, a timeout, a rate limit — is itself
 * and must surface as itself. Declining on the wrong signal would walk the
 * whole ladder on a network blip, bill three completions, and archive the
 * weakest rung as a success.
 */
function classify(error: unknown): Attempt {
  const detail = error instanceof Error ? error.message : String(error);

  if (
    error instanceof Anthropic.APIConnectionError ||
    error instanceof Anthropic.APIUserAbortError
  )
    return { kind: "error", detail };

  if (
    error instanceof Anthropic.UnprocessableEntityError ||
    (error instanceof Anthropic.BadRequestError && REJECTED_PARAM.test(refusalText(error)))
  )
    return { kind: "declined", note: detail };

  return { kind: "error", detail };
}

const issues = (error: z.ZodError): string =>
  `the response did not match the copy schema: ${error.issues
    .slice(0, 5)
    .map((i) => `${i.path.join(".")} ${i.message}`)
    .join("; ")}`;
