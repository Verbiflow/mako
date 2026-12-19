import type { LiveSummary } from "@mako/host/contracts/live-conversations"
import type { ThreadRef } from "@/lib/types"
import { MOCK_MACHINES } from "./mock-cloud-account"

/**
 * `?app=away-device`: another of the person's computers, "Studio Mac", lists four Threads from its checkout of `api`,
 * which this device has too, so the rail files them under this device's `api` heading once their owner proves the link
 * (`projectLink`). `window.awayScene.away()` says the Studio went quiet as the host says it (`quietSince`, `quietWhy`);
 * `back()` says it's back. Its Threads stay listed either way: quiet, they read from their copies in the account.
 */
export const AWAY_DEVICE_SCENE = "away-device"

const HOME = "/Users/you"
export const AWAY_LOCAL = `${HOME}/api`
export const AWAY_FOLDER = "/Users/someone/api"
const STUDIO = "Studio Mac"

const at = (minutes: number) => Date.now() - minutes * 60_000

const THREADS = [
  { id: "a1", title: "Retry the webhooks with backoff", minutes: 4 },
  { id: "a2", title: "Move the invoices to the new schema", minutes: 18 },
  { id: "a3", title: "Trace the slow checkout", minutes: 45 },
  { id: "a4", title: "Write the refunds runbook", minutes: 70 },
]

const conversation = (id: string) => `a7a70000-0000-4000-8000-0000000000${id}`
const thread = (id: string) => `a7a70000-0000-4000-8000-0000000001${id}`
const session = (id: string) => `a7a70000-0000-4000-8000-0000000002${id}`

/** This device's own Threads in `api`. */
export function awayDeviceRefs(): ThreadRef[] {
  const iso = (minutes: number) => new Date(at(minutes)).toISOString()
  return [
    { harness: "claude", nativeId: "away-local-1", path: "/mock/away-device/local-1.jsonl", cwd: AWAY_LOCAL, title: "Tidy the API's error codes", updatedAt: iso(9), startedAt: iso(40), bytes: 8_000 },
  ]
}

/** The Studio's Threads as this device's host lists them, quiet since `quietSince` when given. */
export function awayDeviceSummaries(quietSince?: number): LiveSummary[] {
  return THREADS.map(({ id, title, minutes }) => {
    const source = { account: "u1", device: MOCK_MACHINES.online, generation: 1, conversation: conversation(id), thread: thread(id), session: session(id) }
    const summary: LiveSummary = {
      session: {
        id: conversation(id), harness: "codex", nativeId: `away-${id}`, cwd: AWAY_FOLDER, title,
        connection: "hibernated", status: "ready", modes: [], currentMode: null, configOptions: [],
      },
      revision: 1,
      createdAt: at(minutes + 30),
      promptedAt: at(minutes),
      threadId: thread(id),
      sessionId: session(id),
      threadTitle: title,
      elsewhere: STUDIO,
      elsewhereKind: "desktop",
      accountListed: true,
      rail: { source, project: { folder: AWAY_FOLDER } },
    }
    if (quietSince !== undefined) {
      summary.quietSince = quietSince
      summary.quietWhy = "quit"
    }
    return summary
  })
}
