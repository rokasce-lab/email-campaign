import Anthropic from "@anthropic-ai/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { specToBrief } from "@/lib/spec/to-brief";
import { createAnthropicProvider } from "@/server/ai/anthropic";
import type { GenerateRequest } from "@/server/ai/provider";
import { DEFAULT_VOICE_CHARTER } from "@/server/config";
import { DEFAULT_LEXICONS, DEFAULT_LIMITS } from "@/server/guardrails/lint";
import { fullSpec } from "./spec-fixtures";

const request: GenerateRequest = {
  brief: specToBrief(fullSpec()),
  voiceCharter: DEFAULT_VOICE_CHARTER,
  limits: DEFAULT_LIMITS,
  bannedClaims: DEFAULT_LEXICONS.banned,
  exemplars: [],
  lockedFields: [],
} as GenerateRequest;

const badRequest = (message: string) =>
  Anthropic.APIError.generate(400, { type: "error", error: { type: "invalid_request_error", message } }, undefined, new Headers());

afterEach(() => vi.restoreAllMocks());

describe("an API error from the model", () => {
  it("is reported as itself, and never stops later generations from calling the model", async () => {
    const create = vi.spyOn(Anthropic.Messages.prototype, "create").mockRejectedValue(badRequest("prompt is too long: 250000 tokens > 200000 maximum"));
    const provider = createAnthropicProvider({ apiKey: "k", model: "m", label: "test" });
    for (let run = 1; run <= 3; run++) {
      const result = await provider.generate(request);
      expect(result).toMatchObject({ ok: false, reason: "error", detail: expect.stringContaining("prompt is too long") });
      expect(create, `run ${run} calls the model once`).toHaveBeenCalledTimes(run);
    }
  });

  it("moves to the next way of asking when the endpoint refuses a parameter", async () => {
    const create = vi
      .spyOn(Anthropic.Messages.prototype, "create")
      .mockRejectedValueOnce(badRequest("output_config: Extra inputs are not permitted"))
      .mockRejectedValue(badRequest("prompt is too long"));
    const result = await createAnthropicProvider({ apiKey: "k", model: "m", label: "test" }).generate(request);
    expect(create).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ ok: false, reason: "error", detail: expect.stringContaining("prompt is too long") });
  });
});

describe("answers the app can't read", () => {
  it("never leave the app with no way left to ask the model", async () => {
    const offSchema = { id: "m", type: "message", role: "assistant", model: "m", content: [{ type: "text", text: "not a package" }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
    const create = vi.spyOn(Anthropic.Messages.prototype, "create").mockResolvedValue(offSchema as never);
    const provider = createAnthropicProvider({ apiKey: "k", model: "m", label: "test" });
    await provider.generate(request);
    await provider.generate(request);
    const before = create.mock.calls.length;
    await provider.generate(request);
    expect(create.mock.calls.length, "the third generation still asks the model").toBeGreaterThan(before);
  });
});

describe("a gateway refusing a feature", () => {
  const refusal = (status: number, body: unknown) => Anthropic.APIError.generate(status, body as never, undefined, new Headers());
  it.each([
    ["Vertex's partner-model refusal", { type: "error", error: { type: "invalid_request_error", message: "Request violates constraint allowedPartnerModelFeatures violated: disallowed feature structured_outputs" } }],
    ["a gateway's own error shape", { detail: "output_config: unsupported parameter" }],
  ])("moves to the next way of asking on %s", async (_name, body) => {
    const create = vi
      .spyOn(Anthropic.Messages.prototype, "create")
      .mockRejectedValueOnce(refusal(400, body))
      .mockRejectedValue(badRequest("prompt is too long"));
    await createAnthropicProvider({ apiKey: "k", model: "m", label: "test" }).generate(request);
    expect(create).toHaveBeenCalledTimes(2);
  });
});
