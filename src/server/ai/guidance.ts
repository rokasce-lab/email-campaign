import { rulesFor, type RuleExample } from "@/lib/rules/team-rules";
import type { AppConfig } from "@/server/config";

/**
 * What the copy and image AI are told for one product's campaigns: the voice
 * and visual guidance its own page gives, or the General page's, and when no
 * page gives one, the texts in Settings as before. The examples come from the
 * same pages.
 */
export type ProductGuidance = {
  voiceCharter: string;
  visualRules: string;
  copyExamples: RuleExample[];
  visualExamples: RuleExample[];
};

export function guidanceFor(
  config: Pick<AppConfig, "teamRules" | "voiceCharter" | "visualRules">,
  productId: string | null | undefined,
): ProductGuidance {
  const rules = rulesFor(config.teamRules, productId);
  return {
    voiceCharter: rules.voice ?? config.voiceCharter,
    visualRules: rules.visualGuidance ?? config.visualRules,
    copyExamples: rules.examples.filter((e) => e.kind === "copy"),
    visualExamples: rules.examples.filter((e) => e.kind === "visual"),
  };
}

/**
 * The examples as a prompt shows them. They keep the page's order and carry
 * nothing about the request, so a prompt that holds them still caches.
 */
export function exampleLines(examples: RuleExample[]): string[] {
  return examples.flatMap((e) => [
    `- ${e.topic}`,
    `  Good: ${e.good}`,
    ...(e.notThis ? [`  Not this: ${e.notThis}`] : []),
    ...(e.why ? [`  Why: ${e.why}`] : []),
  ]);
}
