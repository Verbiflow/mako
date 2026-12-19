import type { ThreadIndexAnswer, ThreadIndexHit, ThreadIndexOlder, ThreadIndexOpen, ThreadIndexPage, ThreadIndexQuery } from "@mako/host/contracts/thread-index"
import type { ThreadRef } from "@/lib/types"

/**
 * The mock desk's Thread index: the Threads its rail lists, and older ones it doesn't, each with a little of what was
 * said in it, so the rail's search, its Older Threads, the palette, ⌘⇧F and @-mention find a Thread past the list.
 */
const DAY = 24 * 60 * 60 * 1000

interface MockIndexed extends ThreadIndexHit {
  text: string
}

function older(): MockIndexed[] {
  const now = Date.now()
  return [
    { thread: "0b1d1f8a-0000-4000-8000-0b1d1f8a0b1d", title: "ML-DSA gateway tokens", folder: "/Users/you/api", harness: "codex", activityAt: now - 15 * DAY, state: "cold",
      path: "/mock/older/ml-dsa.jsonl", text: "Make the gateway's connection tokens post-quantum. Pushed backend work at 942202dd; heavy-test lane released." },
    { thread: "0b1d1f8b-0000-4000-8000-0b1d1f8b0b1d", title: "Hybrid ML-DSA device trust", folder: "/Users/you/api", harness: "claude", activityAt: now - 16 * DAY, state: "hot",
      path: "/mock/older/device-trust.jsonl", text: "Every signature becomes hybrid ECDSA P-256 + ML-DSA-65, so a device's trust survives either break." },
    { thread: "0b1d1f8c-0000-4000-8000-0b1d1f8c0b1d", title: "Survey connection token paths", folder: "/Users/you/api", harness: "codex", parent: "0b1d1f8a-0000-4000-8000-0b1d1f8a0b1d",
      activityAt: now - 15 * DAY, state: "cold", path: "/mock/older/token-paths.jsonl", text: "The desktop sync daemon caps its Bearer authorization field at 4,096 characters." },
    { thread: "0b1d1f8d-0000-4000-8000-0b1d1f8d0b1d", title: "Windows startup check", project: "github.com/you/desk", device: "bo", harness: "opencode", activityAt: now - 30 * DAY,
      state: "remote", text: "The launcher waits for the job object before it reports the PID." },
    { thread: "0b1d1f8e-0000-4000-8000-0b1d1f8e0b1d", title: "Seed the billing fixtures", folder: "/Users/you/mako", harness: "cursor", activityAt: now - 41 * DAY, state: "cold",
      path: "/mock/older/billing.jsonl", text: "Fixtures for every plan, with the proration edge cases the tests missed." },
  ]
}

function hits(listed: readonly ThreadRef[]): MockIndexed[] {
  const rows = listed.flatMap((ref): MockIndexed[] => ref.threadId ? [{
    thread: ref.threadId, harness: ref.harness, activityAt: Date.parse(ref.updatedAt ?? "") || Date.now(), state: "hot", path: ref.path, text: "",
    ...ref.title && { title: ref.title }, ...ref.cwd && { folder: ref.cwd },
  }] : [])
  return [...rows, ...older()]
}

function snippet(text: string, needle: string): string | undefined {
  const at = text.toLowerCase().indexOf(needle)
  if (at < 0) return undefined
  const start = Math.max(0, at - 30)
  return `${start ? "…" : ""}${text.slice(start, at + needle.length + 60)}`
}

function hitOf(row: MockIndexed): ThreadIndexHit {
  const hit: ThreadIndexHit & { text?: string } = { ...row }
  delete hit.text
  return hit.state === "remote" ? hit : { ...hit, mention: `thread:${hit.harness ?? "codex"}:${hit.thread}` }
}

export function mockIndexSearch(listed: readonly ThreadRef[], query: ThreadIndexQuery): ThreadIndexAnswer {
  const needle = query.query.trim().toLowerCase()
  const found = hits(listed).flatMap((row) => {
    if (query.topLevel && row.parent) return []
    const named = row.title?.toLowerCase().includes(needle) || row.thread.startsWith(needle)
    const said = snippet(row.text, needle)
    return named || said ? [{ ...hitOf(row), ...said && { snippet: said } }] : []
  })
  const offset = query.offset ?? 0
  return { hits: found.slice(offset, offset + (query.limit ?? 50)), total: found.length, ms: 1, complete: true }
}

export function mockIndexOlder(query: ThreadIndexOlder): ThreadIndexPage {
  const rows = older().filter((row) => !row.parent && row.activityAt < query.before).map(hitOf)
  const offset = query.offset ?? 0
  return { hits: rows.slice(offset, offset + (query.limit ?? 50)), total: rows.length }
}

export function mockIndexOpen(listed: readonly ThreadRef[], thread: string): ThreadIndexOpen {
  const row = hits(listed).find((each) => each.thread === thread)
  if (!row) return { kind: "missing" }
  if (row.state === "remote") return { kind: "remote", thread, ...row.device && { device: row.device }, ...row.title && { title: row.title } }
  const ref: ThreadRef = { harness: row.harness ?? "codex", nativeId: row.thread, path: row.path ?? `/mock/older/${row.thread}.jsonl`, cwd: row.folder ?? "/Users/you",
    threadId: row.thread, title: row.title, updatedAt: new Date(row.activityAt).toISOString() }
  if (row.state === "cold") ref.cold = true
  return { kind: "ref", ref }
}
