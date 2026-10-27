import type { SyntheticPlayerProfile } from "../living-population.ts";

export function normalizePolicy(profile: SyntheticPlayerProfile) {
  return {
    version: "living-policy-v1" as const,
    helpfulness: profile.helpfulness / 100,
    sociability: profile.social_openness / 100,
    competitiveness: profile.competitiveness / 100,
    preferredContent: [...profile.preferred_content],
    preferredRoles: [...profile.preferred_roles],
    patienceMinutes: Math.round(5 + profile.helpfulness / 5),
    preparation: profile.skill_level === "new" ? "guided" : "self_directed",
    disclosure: profile.disclosure_label,
  };
}
export type BehaviorPolicy = ReturnType<typeof normalizePolicy>;
export interface Opportunity {
  id: string;
  content: SyntheticPlayerProfile["preferred_content"][number];
  minutes: number;
  requiresHelp: boolean;
  /** Supplied by native capability/precondition checks, never inferred from preferences. */
  eligible: boolean;
}
export function chooseOpportunity(policy: BehaviorPolicy, opportunities: Opportunity[], remainingMinutes: number): Opportunity | null {
  const score = (o: Opportunity) => (policy.preferredContent.includes(o.content) ? 10 : 0)
    + (o.requiresHelp ? 100 * policy.helpfulness + 20 * policy.sociability - 50 * policy.competitiveness
      : 30 * policy.competitiveness);
  return opportunities.filter(o => o.eligible && Number.isFinite(o.minutes) && o.minutes > 0 && o.minutes <= remainingMinutes)
    .sort((a, b) => score(b) - score(a) || a.id.localeCompare(b.id))[0] ?? null;
}
export function policyPrompt(profile: SyntheticPlayerProfile): string {
  const policy = normalizePolicy(profile);
  return `Behavior preferences (not capabilities): ${JSON.stringify(policy)}. Never claim an action completed without native evidence. Role preferences do not grant class abilities. Decline commitments that exceed actual time or resources.`;
}
