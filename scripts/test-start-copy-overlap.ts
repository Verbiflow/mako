import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import type { LiveStartOptions } from "@mako/host/contracts/live-conversations"
import { declareConversationMethods } from "@mako/host/conversations/index"

/**
 * A new Thread in a worktree puts Mako's copy of its harness in place while the worktree is made: neither needs the
 * other, and each can take seconds. The start still waits for both, and a copy that can't be put in place gives the
 * worktree back.
 */

type Start = (harness: string, cwd: string, options: LiveStartOptions) => Promise<unknown>

function fixture(copy: () => Promise<void>) {
  let start: Start | undefined
  const order: string[] = []
  const worktree = Promise.withResolvers<{ cwd: string; branch: string }>()
  const abandoned: string[] = []
  const live = {
    startFolder: (_harness: string, folder: string) => folder,
    snapshot: () => null,
    start: async (_harness: string, cwd: string) => { order.push(`start in ${cwd}`) },
  }
  const worktrees = {
    prepare: () => {
      order.push("worktree asked")
      return worktree.promise
    },
    unlessSkipped: (_id: string, made: Promise<unknown>) => made,
    attach: async () => {},
    abandon: async (id: string) => { abandoned.push(id) },
  }
  // SAFETY: only the fresh live-start handler runs, against stand-ins for the live conversations and worktrees.
  declareConversationMethods({ handle(channel: string, handler: Start) { if (channel === "mako:live-start") start = handler } } as never, {
    conversations: { live, native: {}, runs: {}, history: {}, continuation: {} },
    profiles: { resolveLaunch: async () => undefined },
    threads: { catalog: {} }, workspaces: { worktrees }, movers: {}, lifecycle: {}, telemetry: { threadCreated() {} }, files: {}, emit() {},
    ownCopyReady: async () => {
      order.push("copy asked")
      await copy()
      order.push("copy ready")
    },
  } as never)
  assert.ok(start)
  return { start, order, worktree, abandoned }
}

{
  const copied = Promise.withResolvers<void>()
  const { start, order, worktree } = fixture(() => copied.promise)
  const conversationId = randomUUID()
  const started = start("codex", "/Users/someone/app", { conversationId, worktree: true, title: "Fix it" })
  await new Promise((done) => setImmediate(done))
  assert.deepEqual(order, ["worktree asked", "copy asked"], "the copy is asked for before the worktree is made")
  worktree.resolve({ cwd: "/Users/someone/worktrees/fix-it", branch: "mako/fix-it" })
  await new Promise((done) => setImmediate(done))
  assert.equal(order.includes("start in /Users/someone/worktrees/fix-it"), false, "the start waits for the copy")
  copied.resolve()
  await started
  assert.deepEqual(order, ["worktree asked", "copy asked", "copy ready", "start in /Users/someone/worktrees/fix-it"])
}

{
  const { start, worktree, abandoned } = fixture(async () => { throw new Error("The download failed") })
  const conversationId = randomUUID()
  const started = start("codex", "/Users/someone/app", { conversationId, worktree: true, title: "Fix it" })
  worktree.resolve({ cwd: "/Users/someone/worktrees/fix-it", branch: "mako/fix-it" })
  await assert.rejects(started, /The download failed/)
  assert.deepEqual(abandoned, [conversationId], "a copy that failed gives the worktree back")
}

console.log("start copy overlap: Mako's copy of the harness is put in place while the worktree is made; the start waits for both")
