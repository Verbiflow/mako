import { createHash } from "node:crypto"
import { stableJsonText } from "../contracts/automations.js"
import { WAIT_LIMIT_MS } from "../contracts/agent-tools.js"
import { pullKey, pullRef } from "../contracts/agents.js"
import type { TurnWaitInput, TurnWaitOn } from "../contracts/thread-tools.js"
import { WAIT_ITEMS_MAX } from "../contracts/wait-commands.js"
import { turnWaitItemKey, WAIT_EVERY_S } from "../contracts/turn-waits.js"

/** Both the tool and host reject filters that could make cancelling the current wait look selective. */
export function waitInputError(input: TurnWaitInput): string | undefined {
  const action = input.action ?? "start"
  const fields = action === "start" ? ["description", "seconds", "on", "returnWhen", "at"] : action === "hold" ? ["seconds", "on", "after"] : []
  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined && !["action", "conversation", "clientKey", ...fields].includes(key)) return `${action} doesn't take ${key}.`
  }
  if (action === "start" && !input.description?.trim()) return "Starting a wait requires a description."
  if (action === "hold") {
    if (input.on?.some((item) => !("fin" in item))) return "hold waits on Fins alone: on takes only {fin} items."
    if (input.seconds !== undefined && !(input.seconds >= 0 && input.seconds <= WAIT_LIMIT_MS / 1000)) return `hold waits up to ${WAIT_LIMIT_MS / 1000} seconds.`
    if (input.after !== undefined && input.after < 0) return "Use the cursor from the last hold for after."
  }
  if (input.seconds !== undefined && input.at !== undefined) return "Pass seconds or at, not both."
  if ((input.on?.length ?? 0) > WAIT_ITEMS_MAX) return `A wait names at most ${WAIT_ITEMS_MAX} things.`
  const seen = new Map<string, number>()
  for (const [index, item] of (input.on ?? []).entries()) {
    if ("sibling" in item && input.on?.length !== 1) return "Wait on one sibling with its exact report key and test run ref."
    const key = selector(item)
    if (!key) return `Invalid event at on[${index}]. Check the target and its length. Name a pull request as owner/name#412, #412 or its URL.`
    const first = seen.get(key)
    if (first !== undefined && "check" in item) return `on[${first}] and on[${index}] share the ${item.check} check slot. Wait on one target, then start the next.`
    if (first !== undefined) return duplicate(first, index)
    seen.set(key, index)
  }
}

export function duplicate(first: number, index: number): string {
  return `on[${first}] and on[${index}] name the same event. Include it only once.`
}

/** Use the stored keys before reads or launches. A new command has no job yet, so compare what would run. */
function selector(item: TurnWaitOn): string | undefined {
  if ("sibling" in item) {
    if (!item.sibling.trim() || !item.clientKey.trim() || item.clientKey.length > 200 || !item.testRun.trim() || item.testRun.length > 512) return undefined
    return JSON.stringify([item.sibling, item.clientKey, item.testRun])
  }
  if ("fin" in item) return item.fin.trim() ? `fin:${item.fin.trim()}` : undefined
  if ("pull" in item) {
    const ref = pullRef(item.pull)
    return ref && pullKey(ref).length <= 300 ? `pull:${pullKey(ref)}` : undefined
  }
  if ("check" in item) {
    if (item.target !== undefined && (!item.target.trim() || item.target.length > 32)) return undefined
    // Only one target can hold the app’s slot for this tier.
    return turnWaitItemKey({ kind: "check", tier: item.check })
  }
  if (item.device !== undefined && (!item.device.trim() || item.device.length > 200)) return undefined
  if ("ask" in item) return item.ask.trim() && item.ask.length <= 200 ? turnWaitItemKey({ kind: "device", ...item }) : undefined
  if ("job" in item) return item.job.trim() && item.job.length <= 64 ? `process:${item.job}` : undefined
  if (item.cwd !== undefined && (!item.cwd.trim() || item.cwd.length > 4096)) return undefined
  if ("passes" in item) return `condition:${item.device ?? ""}:${item.passes}`
  return JSON.stringify([item.device, item.cwd, item.run])
}

/** Object order and alternate spellings of the same pull must not change a retry's intent. */
export function waitDigest(input: TurnWaitInput): string {
  const on = input.on?.map((item) => {
    if ("pull" in item) return { ...item, pull: pullKey(pullRef(item.pull)!) }
    if ("passes" in item) return { ...item, every: item.every ?? WAIT_EVERY_S.usual }
    return item
  })
  const intent = { description: input.description?.trim(), on: on ?? [], seconds: input.seconds, at: input.at === undefined ? undefined : Date.parse(input.at), returnWhen: input.returnWhen ?? "any" }
  return createHash("sha256").update(stableJsonText(intent)).digest("hex")
}
