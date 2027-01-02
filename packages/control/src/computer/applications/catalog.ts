import { macGuidance } from "./mac.js"

// Bump this when either the identity set or the advice changes.
export const guidanceVersion = "1"

const byBundle = new Map(Object.entries(macGuidance))

// The caller establishes current target identity. A match only selects optional text.
export function applicationGuidance(
  platform: string,
  bundleId: string
): string | undefined {
  return platform === "darwin" ? byBundle.get(bundleId) : undefined
}
