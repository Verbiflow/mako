import { providerTextEvidence, usageLimitWords } from "../../contracts/provider-failure.js"
import type { ProviderFailureEvidence } from "../../contracts/provider-failure-evidence.js"

/** Execution errors retain OpenCode's native type, before prose supplies any fallback. */
export function openCodeFailureEvidence(error: { type: string; message: string }): ProviderFailureEvidence {
  // Its quota is the plan's (`opencode-notice.ts` reads both as a usage limit); a rate limit is the plan's only when its words say so.
  if (error.type === "provider.quota") return { kind: "rate-limited", source: "native-limit" }
  if (error.type === "provider.rate-limit") return usageLimitWords(error.message) ? { kind: "rate-limited", source: "native-limit" } : { kind: "rate-limited", source: "native-error" }
  return providerTextEvidence(error.message)
}
