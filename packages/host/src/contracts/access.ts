/**
 * Provider-neutral access tiers.
 *
 * Every provider describes its permission behaviour in its own vocabulary:
 * Claude has `acceptEdits` and `bypassPermissions`, Codex has an approval
 * policy plus a sandbox, Cursor's local SDK exposes Agent, Devin advertises
 * `bypass`, and Grok takes a launch flag. The desk
 * shows one ladder. A provider mode carries the tier it implements; a tier the
 * provider cannot implement is absent. Native policy details remain provider-owned.
 */
export const ACCESS_TIER_NAMES = ["plan", "chat", "ask", "edits", "auto", "full", "deny"] as const
export type AccessTier = (typeof ACCESS_TIER_NAMES)[number]

/** Who makes the tier true. */
export type AccessEnforcement =
  /** The provider enforces it natively. */
  | "provider"
  /** The provider reads it when its process starts; a running session keeps its launch tier. */
  | "launch"
  /** Mako answers the agent's tool requests the tier covers, as they come, on top of one of the agent's own modes. */
  | "mako"

export interface AccessTierInfo {
  tier: AccessTier
  label: string
  summary: string
}

/** Least to most permissive, which is also the picker order. */
export const ACCESS_TIERS: readonly AccessTierInfo[] = [
  { tier: "plan", label: "Plan", summary: "Reads and proposes a plan. No edits." },
  { tier: "chat", label: "Chat", summary: "Answers questions. No edits or commands." },
  { tier: "ask", label: "Ask before acting", summary: "Edits and commands wait for your approval." },
  { tier: "edits", label: "Accept edits", summary: "File edits run. Commands wait for approval." },
  { tier: "auto", label: "Auto review", summary: "The provider's reviewer approves routine actions and asks about the rest." },
  { tier: "full", label: "Full access", summary: "Nothing waits for approval: it answers its Fins' approvals and merges its own pull requests. Use in a workspace you can throw away." },
  { tier: "deny", label: "Deny unapproved", summary: "Unapproved tools fail instead of asking." },
]

export function accessTierInfo(tier: AccessTier): AccessTierInfo {
  const info = ACCESS_TIERS.find((item) => item.tier === tier)
  if (!info) throw new Error(`Unknown access tier ${tier}`)
  return info
}

/** Host-defined mode ids carry their tier so preferences survive provider changes. */
export function accessModeId(tier: AccessTier): string {
  return `access:${tier}`
}

export function accessTierOfModeId(id: string): AccessTier | null {
  if (!id.startsWith("access:")) return null
  const name = id.slice("access:".length)
  const info = ACCESS_TIERS.find((item) => item.tier === name)
  return info ? info.tier : null
}

interface ModeReport {
  modes: readonly { id: string; access?: AccessTier }[]
  currentMode?: string | null
  planReturn?: string
}

/**
 * The mode a session goes back to when it leaves Plan, from the session as last written (`before`) and as reported now
 * (`after`): the mode it was in when it entered Plan, or the one its start named beside Plan, kept while it plans and
 * dropped once it's in any other mode. A report that names no mode yet (a process still starting) keeps it.
 */
export function carriedPlanReturn(before: ModeReport, after: ModeReport): string | undefined {
  const mode = (session: ModeReport) => session.modes.find((offered) => offered.id === session.currentMode)
  const now = mode(after)
  if (!now) return after.planReturn ?? before.planReturn
  if (now.access !== "plan") return undefined
  if (after.planReturn) return after.planReturn
  const was = mode(before)
  return was && was.access !== "plan" ? was.id : before.planReturn
}

/** The tier a live session runs on: the mode it launched in, else the one it's in, by its driver's word or Mako's mode id. */
export function sessionAccessTier(session: { launchMode?: string; currentMode?: string | null; modes: readonly { id: string; access?: AccessTier }[] } | undefined): AccessTier | undefined {
  const mode = session?.launchMode ?? session?.currentMode ?? ""
  return session?.modes.find((offered) => offered.id === mode)?.access ?? accessTierOfModeId(mode) ?? undefined
}

/**
 * A driver's answer to an access change its process can't take while it runs: the harness reads that level only when it
 * launches (Grok's `--permission-mode`, OpenCode's per-process presets). The conversation starts the process again on
 * it once it comes to rest (`LiveConversations.setMode`), so the change applies to the next message.
 */
export class LaunchAccessChange extends Error {
  override readonly name = "LaunchAccessChange"
}

/** Whether `error` is a driver's `LaunchAccessChange`, by name, so it holds across a wrapper that copied the error. */
export function launchAccessChange(error: Error): boolean {
  return error.name === "LaunchAccessChange"
}
