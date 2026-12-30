import type { LiveRequest } from "@mako/host/contracts/live-conversations"
import { addTokens } from "@mako/host/contracts/usage-ledger"

/** One explicitly scoped task. Only per-turn deltas count. Transport calls and provider inference calls differ. */
export function measureCoordination(
  requests: readonly Pick<LiveRequest, "id" | "spend" | "dispatchedAt" | "digest" | "joinedInto">[],
  elapsedMs: number,
  verified: boolean | null,
  inferenceCalls: number | null = null,
) {
  const turns = new Map(requests.filter(request => request.dispatchedAt !== undefined && !request.joinedInto).map(request => [request.id, request]))
  let measured = 0
  let wakes = 0
  let tokens
  for (const { spend, digest } of turns.values()) {
    if (digest) wakes += 1
    if (!spend?.tokens || spend.unrecorded === "tokens") continue
    tokens = addTokens(tokens, spend.tokens)
    measured += 1
  }
  return {
    verified, elapsedMs, turns: turns.size, wakes, inferenceCalls, unknownTurns: turns.size - measured,
    measured: tokens ? { uncached: tokens.input, cacheRead: tokens.cacheRead, cacheWrite: tokens.cacheWrite, output: tokens.output } : null,
  }
}
