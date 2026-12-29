export const TIDY_EVIDENCE_BYTES = 7600

export interface Evidence {
  objective: string
  latest: string
  reply: string
}

export function tidyEvidence(requests: readonly string[], answer?: string, goal?: string): Evidence | null {
  const latest = requests.at(-1)
  const reply = answer?.trim()
  if (latest === undefined || !reply) return null
  const objective = [goal, ...requests.slice(0, -1)].filter(Boolean).join("\n") || latest
  return { objective, latest, reply }
}

export function quietEnough(activity: number, cutoff: number): boolean {
  return activity > 0 && activity <= cutoff
}

export function quietHours(days: number): number {
  return Math.min(72, Math.max(6, days * 8))
}

/** The same evidence boundary applies before any model call or local manual review. */
export function localVerdict(evidence: Evidence | null) {
  if (!evidence || !evidence.objective || !evidence.latest || !evidence.reply) return "incomplete"
  if (/\b(?:waiting for (?:your|approval)|still blocked|could not verify|not yet complete|tests? failed)\b/i.test(evidence.reply)) return "blocked"
  if (evidence.latest !== evidence.objective && /^(?:that fixed it|this is complete|everything works now|that answers my question)[.!]?$/i.test(evidence.latest)) return "confirmed"
  return Buffer.byteLength(JSON.stringify(evidence)) <= TIDY_EVIDENCE_BYTES ? "uncertain" : "oversize"
}
