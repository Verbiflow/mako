import type { LiveSnapshot, LiveSummary } from "@mako/host/contracts/live-conversations"
import type { PrincipalId } from "@mako/host/contracts/thread-identity"
import { TERMINAL_NOT_ON_MACHINE } from "@mako/host/contracts/terminal"
import { personPromptedAt } from "@mako/host/contracts/worked-at"

/*
 * A Thread already in the cloud, for the desk's fixtures (`?mock&app=cloud-thread`): its folder is a cloud machine's,
 * so its shells, pull requests and editor go where it runs. `&shell=older`: its machine runs a Mako from before shells
 * there. `&copy=1`: it was moved from this Mac, which keeps a copy of its folder that opens in an editor. `&peer=1`:
 * it runs on another of the person's desktops ("Studio") instead, published to the account with its source.
 */

export const CLOUD_THREAD_CONVERSATION = "c10d0c10-0001-4000-8000-00000000c10d"
const CLOUD_THREAD_ID = "c10d0c10-0000-4000-8000-00000000c10d"
const CLOUD_THREAD_SESSION = "c10d0c10-1001-4000-8000-00000000c10d"
export const CLOUD_THREAD_CWD = "/Users/you/src/shop"
export const CLOUD_THREAD_TITLE = "Retry failed charges with backoff"
const STARTED = Date.now() - 50 * 60_000

const scene = () => ("location" in globalThis ? new URLSearchParams(globalThis.location.search) : new URLSearchParams())

const peer = () => scene().get("peer") === "1"
const PEER_SOURCE = { account: "mock-account", device: "mock-studio", generation: 1, session: CLOUD_THREAD_SESSION, thread: CLOUD_THREAD_ID, conversation: CLOUD_THREAD_CONVERSATION }

/** Whether the fixture is on. */
export function cloudThreadScene(): boolean {
  return scene().get("app") === "cloud-thread"
}

export function cloudThreadSnapshot(): LiveSnapshot {
  const request = {
    id: "c10d0c10-8000-4000-8000-000000000001", createdAt: STARTED, text: "Retry failed charges with exponential backoff, and cover it with a test.", attachments: [], status: "completed" as const,
    // The person sent it, as the host records each message it admits: what a suggested next prompt follows.
    // SAFETY: a fixed UUID, the shape `PrincipalIdSchema` brands.
    actor: { kind: "person" as const, principal: "c10d0c10-8000-4000-8000-0000000000aa" as PrincipalId },
  }
  return {
    session: {
      id: CLOUD_THREAD_CONVERSATION,
      harness: "codex",
      nativeId: "019a0000-0000-7000-8000-0000000c10d0",
      cwd: CLOUD_THREAD_CWD,
      title: CLOUD_THREAD_TITLE,
      connection: "connected",
      status: "ready",
      modes: [{ id: "default", name: "Ask", access: "ask" }],
      currentMode: "default",
      configOptions: [],
    },
    revision: 1,
    createdAt: STARTED,
    threadPath: "/mock/cloud-thread.jsonl",
    threadId: CLOUD_THREAD_ID,
    sessionId: CLOUD_THREAD_SESSION,
    elsewhere: peer() ? "Studio" : "a cloud machine",
    ...(peer() && { rail: { source: PEER_SOURCE } }),
    base: null,
    permissions: [],
    requests: [request],
    blocks: [
      { type: "user", text: request.text, requestId: request.id },
      { type: "tool", id: "c10d-run", toolKind: "execute", title: "npm test -- charges", input: "{\"command\":\"npm test -- charges\"}", output: "14 passing", status: "completed" },
      { type: "text", text: "Failed charges now retry three times, 2 s, 8 s and 30 s apart, and the new test covers each wait." },
    ],
  }
}

export function cloudThreadSummary(): LiveSummary {
  const { session, revision, createdAt, threadPath, threadId, sessionId, requests, elsewhere, rail } = cloudThreadSnapshot()
  return { session, revision, createdAt, threadPath, threadId, sessionId, elsewhere, ...(rail && { rail }), threadTitle: CLOUD_THREAD_TITLE, promptedAt: personPromptedAt(requests, undefined) }
}

/** What the fixture's machine says to a shell asked of it: nothing (it opens one), or that it's from before shells. */
export function cloudShellRefusal(conversation: string | undefined): string | undefined {
  return conversation === CLOUD_THREAD_CONVERSATION && scene().get("shell") === "older" ? TERMINAL_NOT_ON_MACHINE : undefined
}

/** What opening the cloud Thread's folder here says: nothing with a copy of it on this Mac (`&copy=1`). */
export function cloudOpenRefusal(path: string): string | undefined {
  if (!cloudThreadScene() || !(path === CLOUD_THREAD_CWD || path.startsWith(`${CLOUD_THREAD_CWD}/`)) || scene().get("copy") === "1") return undefined
  return "Its folder is on a cloud machine, and this Mac has no copy of it to open."
}
