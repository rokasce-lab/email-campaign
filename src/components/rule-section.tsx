import { describeName, slotWords, type RuleSection, type RulesProposal } from "@/lib/rules/team-rules";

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
  if (section === "footerBlocks")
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
