import { describe, expect, it } from "vitest";
import { specToBrief } from "@/lib/spec/to-brief";
import { buildUserMessage } from "@/server/ai/prompt";
import { DEFAULT_LEXICONS, DEFAULT_LIMITS } from "@/server/guardrails/lint";
import { DEFAULT_VOICE_CHARTER } from "@/server/config";
import { fullSpec } from "./spec-fixtures";

const bullets = "- renew early\n- keep the price";
const dpText = "DP: loyalty offer\nnoDP: from {{price_1m-2y_basic}}/month";

describe("free text with new lines", () => {
  const spec = fullSpec({ promotedAction: bullets, mainTg: bullets, mainTopic: bullets, otherElements: bullets });
  spec.details.deal.dpText = dpText;
  const brief = specToBrief(spec);

  it("keeps the new lines in the brief", () => {
    expect(brief.promotedAction).toBe(bullets);
    expect(brief.mainTg).toBe(bullets);
    expect(brief.mainMessage).toBe(bullets);
    expect(brief.contextForAi).toContain(`Other elements to mention: ${bullets}`);
    expect(brief.facts.extra.find((e) => e.label === "DP text")?.value).toBe(dpText);
  });

  it("keeps the new lines in the AI prompt and indents a multi-line DP instruction under its bullet", () => {
    const text = buildUserMessage({
      brief,
      voiceCharter: DEFAULT_VOICE_CHARTER,
      limits: DEFAULT_LIMITS,
      bannedClaims: DEFAULT_LEXICONS.banned,
      exemplars: [],
      lockedFields: [],
      targetTouchpointKeys: [brief.touchpoints[0]!.key],
      otherSends: [],
    });
    expect(text).toContain("- renew early\\n- keep the price");
    expect(text).toContain("Use this DP wording: DP: loyalty offer\n    noDP: from");
  });
});
