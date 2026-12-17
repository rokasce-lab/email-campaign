import { describeName, slotWords, type RuleSection, type RulesProposal } from "@/lib/rules/team-rules";
import { describeCheck, PAGE_LIMIT_KEYS, PAGE_LIMITS } from "@/lib/rules/team-checks";

/** One section of the team rules, as read from a page or as saved. */
export function SectionBody({ section, value }: { section: RuleSection; value: RulesProposal[RuleSection] }) {
  if (!value || (Array.isArray(value) && value.length === 0)) return <p className="bodyXs text-tertiary">Not imported yet.</p>;
  if (section === "naming") {
    const naming = value as NonNullable<RulesProposal["naming"]>;
    return (
      <div className="space-y-1 bodyXs">
        <p>Campaign name: {describeName(naming, "campaign")}</p>
        <p>Each email adds: {naming.parts.filter((p) => p.scope === "email").map((p) => p.label).join(", ")}</p>
        {naming.examples.length > 0 && (
          <p className="text-tertiary">
            Examples: <span className="font-mono">{naming.examples.join(", ")}</span>
          </p>
        )}
      </div>
    );
  }
  if (section === "voice" || section === "visualGuidance")
    return <p className="whitespace-pre-wrap break-words bodyXs">{value as string}</p>;
  if (section === "examples")
    return (
      <ul className="space-y-2 bodyXs">
        {(value as NonNullable<RulesProposal["examples"]>).map((e, i) => (
          <li key={`${i}-${e.topic}`} className="space-y-0.5">
            <p>
              <span className="font-medium">{e.topic}</span> <span className="text-tertiary">({e.kind === "visual" ? "visual" : "copy"})</span>
            </p>
            <p>Good: {e.good}</p>
            {e.notThis && <p>Not this: {e.notThis}</p>}
            {e.why && <p className="text-tertiary">Why: {e.why}</p>}
          </li>
        ))}
      </ul>
    );
  if (section === "checks")
    return (
      <ul className="space-y-2 bodyXs">
        {(value as NonNullable<RulesProposal["checks"]>).map((c) => (
          <li key={c.id} className="space-y-0.5">
            <p>
              <span className="font-medium">{c.name}</span> <span className="text-tertiary">{describeCheck(c)}</span>
            </p>
            <p>Good: {c.good}</p>
            <p>Not this: {c.notThis}</p>
            {c.why && <p className="text-tertiary">Why: {c.why}</p>}
          </li>
        ))}
      </ul>
    );
  if (section === "limits") {
    const limits = value as NonNullable<RulesProposal["limits"]>;
    return (
      <ul className="space-y-1 bodyXs">
        {PAGE_LIMIT_KEYS.filter((k) => limits[k] !== undefined).map((k) => (
          <li key={k}>
            {PAGE_LIMITS[k].label}: <span className="font-mono">{limits[k]}</span>
          </li>
        ))}
      </ul>
    );
  }
  if (section === "bannedPhrases" || section === "warningPhrases" || section === "disclaimerWording")
    return (
      <ul className="bodyXs">
        {(value as string[]).map((phrase) => (
          <li key={phrase}>{phrase}</li>
        ))}
      </ul>
    );
  if (section === "footerBlocks" || section === "allowedLinks")
    return (
      <ul className="font-mono bodyXs">
        {(value as string[]).map((b) => (
          <li key={b}>{b}</li>
        ))}
      </ul>
    );
  if (section === "templateSlots")
    return (
      <ul className="space-y-1 bodyXs">
        {(value as NonNullable<RulesProposal["templateSlots"]>).map((row, i) => {
          const words = slotWords(row.slot, row.value);
          return (
            <li key={`${i}-${row.slot}`}>
              {words.slot}: {row.slot === "footer" ? <span className="font-mono">{words.value}</span> : words.value}
            </li>
          );
        })}
      </ul>
    );
  const colours = value as NonNullable<RulesProposal["buttonColours"]>;
  return (
    <ul className="space-y-1 bodyXs">
      {(["transactional", "marketing"] as const).map((k) => {
        const colour = colours[k];
        return (
          <li key={k} className="flex items-center gap-2">
            {colour && <span aria-hidden className="inline-block h-3 w-6 rounded-xs" style={{ background: colour }} />}
            {k === "transactional" ? "Transactional" : "Marketing"} emails:{" "}
            {colour ? <span className="font-mono">{colour}</span> : <span className="text-tertiary">not on this page</span>}
          </li>
        );
      })}
    </ul>
  );
}
