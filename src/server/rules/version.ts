import { desc } from "drizzle-orm";
import { NO_RULES, type TeamRules } from "@/lib/rules/team-rules";
import { getConfig } from "@/server/config";
import { db } from "@/server/db";
import { teamRulesVersions } from "@/server/db/schema";
import { ruleContentOf } from "./reading";

/** The rules themselves, as a save compares them: where they came from is not a change. */
const content = (rules: TeamRules) => ruleContentOf({ all: rules.all, products: rules.products, ruleStates: rules.ruleStates });

/**
 * The team rules version in use now, as Admin → Team rules numbers it: the
 * newest one kept. Rules saved before their history was kept become version 1
 * at the next change, so they count as version 1 until then. Null while no
 * team rules were ever saved. Each generation records it, so a draft can be
 * traced to the voice, guidance, examples and limits it was written with.
 */
export async function teamRulesVersionInUse(): Promise<number | null> {
  const [latest] = await db.select({ n: teamRulesVersions.versionNo }).from(teamRulesVersions).orderBy(desc(teamRulesVersions.versionNo)).limit(1);
  if (latest) return latest.n;
  return content((await getConfig()).teamRules) === content(NO_RULES) ? null : 1;
}
