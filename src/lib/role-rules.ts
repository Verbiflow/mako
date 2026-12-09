import { ROLE_READERS, type RoleRules } from "@mako/host/contracts/fin-tuning"
import { formatTokens } from "./format"

/** Each role's field on every device's Settings › Models (`ROLE_RULES`): who reads it, the line under it, an example rule. */
export const ROLE_FIELDS: readonly { role: RoleRules; description: string; placeholder: string }[] = [
  { role: "forFins", description: "Your own words, which every Fin reads before it starts.", placeholder: "Run the tests you touch before you report" },
  { role: "forLeads", description: "Your own words, which any Thread reads before it starts a Fin, Apexes included.", placeholder: "Ask me before starting more than four Fins" },
  { role: "forApexes", description: "Your own words, which every Apex you made reads beside its own rules.", placeholder: "Keep your plan to what needs me this week" },
]

/** A role's field title, "For every Fin": the same readers its rules' line names to agents. */
export function roleLabel(role: RoleRules): string {
  return `For ${ROLE_READERS[role]}`
}

/** About four characters a token: a rough count, said as one. */
export function roughTokens(text: string): string {
  return `~${formatTokens(Math.ceil(text.length / 4))} tokens`
}
