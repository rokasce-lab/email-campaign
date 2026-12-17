import { describe, expect, it } from "vitest";
import { lineRewrite } from "@/components/copy-items";
import type { GenerationStatusView } from "@/server/actions/ai";

const run = (over: Partial<GenerationStatusView>): GenerationStatusView => ({
  id: "j",
  status: "running",
  scope: { kind: "field", touchpointKey: "main", variantKey: "v1", path: "header" },
  hasInstruction: true,
  progress: null,
  result: null,
  lastError: null,
  startedAt: 1,
  createdAt: 1,
  updatedAt: 1,
  ...over,
});
const line = { touchpointKey: "main", variantKey: "v1", path: "header" };

describe("lineRewrite", () => {
  it("matches only the line the running field rewrite targets", () => {
    expect(lineRewrite(run({}), line)).not.toBeNull();
    expect(lineRewrite(run({}), { ...line, path: "preheader" })).toBeNull();
    expect(lineRewrite(run({}), { ...line, variantKey: "v2" })).toBeNull();
    expect(lineRewrite(run({}), { ...line, touchpointKey: "rem1" })).toBeNull();
  });
  it("ignores finished runs and wider scopes", () => {
    expect(lineRewrite(run({ status: "done" }), line)).toBeNull();
    expect(lineRewrite(run({ status: "queued" }), line)).not.toBeNull();
    expect(lineRewrite(run({ scope: { kind: "campaign" } }), line)).toBeNull();
    expect(lineRewrite(null, line)).toBeNull();
  });
});
