import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { listJournal, LiveJournal, storedRetirementState } from "@mako/host/conversations/live-journal"
import { ThreadStore } from "@mako/host/threads/store"
import { tidyDecisions } from "@mako/host/threads/tidy"
import { TIDY_REASONS } from "@mako/host/contracts/tidy"
import { auditSnapshot } from "./performance-audit-fixtures"

const root = mkdtempSync(join(tmpdir(), "tidy-cold-"))
const path = join(root, "threads.sqlite")
try {
  for (const status of ["queued", "held", "dispatching", "uncertain", "interrupted", "completed"] as const) {
    const id = randomUUID()
    const snapshot = auditSnapshot(0)
    snapshot.session.id = id
    snapshot.session.status = "ready"
    snapshot.requests.push({ id: randomUUID(), text: "fixture", createdAt: 2, status, attachments: [] })
    const journal = new LiveJournal(root, id)
    journal.commit(snapshot)
    await journal.close()
    const previous = new ThreadStore(path)
    const { thread, session } = previous.registerJournal({ conversationId: id, createdAt: 1, harness: "fixture", bindings: [] }, { kind: "service", name: "migration" })
    previous.close()

    const store = new ThreadStore(path)
    try {
      const listed = listJournal(root, id)
      assert.ok("found" in listed && listed.found)
      const summary = { ...listed.found, threadId: thread, sessionId: session }
      let read = false
      const decisions = tidyDecisions({
        threads: { store, archives: { hidden: () => new Set() }, catalog: { activityFor: () => undefined } },
        automationStore: { runByConversation: () => undefined },
        live: {
          summaries: () => [summary], lastMoved: () => summary.lastMoved, blocksArchive: () => false,
          requests: () => undefined,
          coldSettled: conversation => read && storedRetirementState(root, conversation)?.finished === true,
        },
        native: { list: () => [] }, emit: () => {},
      })
      assert.deepEqual(decisions.candidates(), [], "unknown until the reader answers")
      read = true
      const candidates = decisions.candidates()
      assert.equal(candidates.length, status === "completed" ? 1 : 0, status)
      if (status !== "completed") continue
      const proposal = decisions.suggest(candidates[0]!, TIDY_REASONS[0])
      assert.ok(proposal)
      read = false
      assert.throws(() => decisions.review(thread, { id: proposal.id, action: "approve" }, randomUUID()))
      read = true
      store.queueSpawn({ op: "start:pending:1", tree: thread, at: Date.now(), record: "{}" })
      assert.throws(() => decisions.review(thread, { id: proposal.id, action: "approve" }, randomUUID()))
      assert.deepEqual(store.doneRequests(), [])
    } finally { store.close() }
  }
} finally { rmSync(root, { recursive: true, force: true }) }
