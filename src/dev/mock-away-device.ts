import type { ThreadPage } from "@mako/sessions"
import { copySnapshot } from "@mako/host/contracts/copy-history"
import type { LiveSnapshot, LiveSummary } from "@mako/host/contracts/live-conversations"
import type { ThreadRef } from "@/lib/types"
import { MOCK_MACHINES } from "./mock-cloud-account"

/**
 * `?app=away-device`: another of the person's computers, "Studio Mac", lists four Threads from its checkout of `api`,
 * which this device has too, so the rail files them under this device's `api` heading once their owner proves the link
 * (`projectLink`). `window.awayScene.away()` says the Studio went quiet as the host says it (`quietSince`, `quietWhy`);
 * `back()` says it's back. Its Threads stay listed either way: quiet, one opened reads from its copy in the account, as
 * the host answers it (`copySnapshot`). `&identity`: its rows carry their project's identity, as owners that list it do
 * (`rail.project.identity`); `&quiet`: the Studio is already away when this desk starts, so nothing can be proved.
 */
export const AWAY_DEVICE_SCENE = "away-device"

const HOME = "/Users/you"
export const AWAY_LOCAL = `${HOME}/api`
export const AWAY_FOLDER = "/Users/someone/api"
const STUDIO = "Studio Mac"
/** The identity of `api` on both devices: the repository both checkouts are of. */
export const AWAY_IDENTITY = "github.com/acme/api"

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

/** The Studio's Threads as this device's host lists them, quiet since `quietSince` when given, with `identity` when its rows say it. */
export function awayDeviceSummaries(quietSince?: number, identity?: string): LiveSummary[] {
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
      rail: { source, project: { folder: AWAY_FOLDER, ...identity && { identity } } },
    }
    if (quietSince !== undefined) {
      summary.quietSince = quietSince
      summary.quietWhy = "quit"
    }
    return summary
  })
}

/** What each of the Studio's Threads holds: the person's message and the answer it got. */
const TRANSCRIPTS = new Map<string, readonly [ask: string, answer: string]>([
  ["a1", ["Retry the webhooks with exponential backoff, and log each attempt.", "Webhooks now retry five times, 1 s to 16 s apart, and each attempt is logged with its status."]],
  ["a2", ["Move the invoices to the new schema without downtime.", "The migration copies invoices in batches of 500, then swaps the table in one transaction."]],
  ["a3", ["Find why checkout is slow.", "The tax lookup ran once per line item. It now runs once per cart, and checkout takes 180 ms."]],
  ["a4", ["Write a runbook for refunds.", "The runbook covers full and partial refunds, disputes, and what to check before each."]],
])

/**
 * One of the Studio's Threads as this device reads it: live from the Studio while it's there, from its copy in the
 * account while it's away (`copySnapshot`, `copyThreadPage`): the same entries, saved when it went quiet.
 */
export function awayDeviceSnapshot(summary: LiveSummary): LiveSnapshot {
  const id = summary.session.nativeId?.replace(/^away-/, "") ?? ""
  const [ask, answer] = TRANSCRIPTS.get(id) ?? ["", ""]
  if (summary.quietSince === undefined) {
    const request = { id: `a7a70000-0000-4000-8000-0000000003${id}`, createdAt: summary.promptedAt ?? summary.createdAt, text: ask, attachments: [], status: "completed" as const }
    return { ...summary, base: null, permissions: [], requests: [request], blocks: [{ type: "user", text: ask, requestId: request.id }, { type: "text", text: answer }] }
  }
  const at = summary.quietSince
  const entries: ThreadPage["entries"] = [{ id: `${id}-0`, type: "user", text: ask }, { id: `${id}-1`, type: "text", text: answer }]
  const base: ThreadPage = {
    ref: { harness: summary.session.harness, nativeId: summary.session.nativeId ?? id, path: `copy:${summary.session.id}`, revision: `n:${at}`, updatedAt: new Date(at).toISOString(), title: summary.session.title, cwd: summary.session.cwd },
    entries, start: 0, total: entries.length, hasEarlier: false,
  }
  return copySnapshot({ conversationId: summary.session.id, harness: summary.session.harness, createdAt: summary.createdAt, listed: summary, waiting: [], waitingChanges: 0 }, base)
}
