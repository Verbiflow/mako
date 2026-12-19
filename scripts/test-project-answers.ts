// An owner's refusal of a placement it no longer publishes is asked about once: one read of the account's list, no
// retry on a roster restart or a host restart, and a new question only when the owner publishes a different placement.
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { setTimeout as sleep } from "node:timers/promises"
import { Git } from "@mako/git"
import type { Json } from "@mako/protocol"
import type { ListedSession } from "@mako/protocol/thread-listing"
import { followHostLog, type HostLogLine } from "@mako/host/base/host-log"
import { PROJECT_SOURCE_STALE, PROJECT_SOURCE_PENDING, type ProjectRequest } from "@mako/host/contracts/synced-project"
import { ProjectAnswers } from "@mako/host/conversations/project-answers"
import { ProjectLinks } from "@mako/host/conversations/project-links"
import { ProjectSync } from "@mako/host/conversations/project-sync"
import { PlacedCheckouts } from "@mako/host/conversations/placed-checkouts"
import type { RecentProjects } from "@mako/host/conversations/recent-projects"

const account = randomUUID()
const here = randomUUID()
const owner = randomUUID()

function row(generation = 1, session = randomUUID()): ListedSession {
  return {
    session, conversation: randomUUID(), thread: randomUUID(), generation, harness: "fixture", state: "idle",
    runsOn: { kind: "device", deviceId: owner }, project: { folder: "/work/shop" }, folder: "/work/shop",
    createdAt: new Date(Date.now() - 60_000).toISOString(), activityAt: new Date(Date.now() - 1_000).toISOString(),
    listedAt: new Date().toISOString(),
  }
}

/** A desktop whose owner answers every request as `answer` does, counting reads and relists. */
function desktop(root: string, answer: (request: ProjectRequest) => Json | undefined, file = join(root, "answers.json")) {
  const reads: ProjectRequest[] = []
  let relists = 0
  let recent: RecentProjects | undefined
  const git = new Git()
  const sync = new ProjectSync({
    git,
    // SAFETY: only these fields of the connected desktop are used by sync.
    account: () => ({ status: "signed-in", connection: "connected", account: { id: account, githubId: null }, device: { id: here } }) as never,
    watch: scheduler => {
      recent = scheduler
      return () => { recent = undefined }
    },
    folders: () => [],
    destination: async () => here,
    current: async () => true,
    read: async request => {
      reads.push(request)
      return answer(request)
    },
    relist: async () => { relists++ },
    changed: () => {},
  }, new ProjectLinks(root), new PlacedCheckouts({ git, projects: join(root, "projects"), known: () => [] }), new ProjectAnswers(file))
  return {
    sync, reads,
    relists: () => relists,
    list(rows: ListedSession[]) {
      assert.ok(recent, "the roster is watched")
      recent.update(rows, account, here)
    },
    async ready() {
      await sync.answers.loaded
      sync.refresh()
    },
    restartRoster(rows: ListedSession[]) {
      assert.ok(recent)
      recent.clear()
      recent.update(rows, account, here)
    },
  }
}

async function settle(reads: unknown[], count: number) {
  for (let waited = 0; waited < 3_000 && reads.length < count; waited += 25) await sleep(25)
  // Past the roster's half-second spacing, so a retry would have started by now.
  await sleep(700)
}

test("a stale placement leads to one read of the account's list and no retry across roster and host restarts", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "project-answers-")))
  const lines: HostLogLine[] = []
  const stop = followHostLog(line => { if (line.scope === "project-sync") lines.push(line) })
  try {
    const first = desktop(root, () => { throw new Error(PROJECT_SOURCE_STALE) })
    await first.ready()
    const stale = row()
    first.list([stale])
    await settle(first.reads, 1)
    assert.equal(first.reads.length, 1)
    assert.equal(first.relists(), 1, "a stale answer reads the account's list once")
    // A reconnect or a list gap restarts the roster: the same placement isn't asked about again.
    for (let n = 0; n < 3; n++) {
      first.restartRoster([stale])
      await sleep(600)
    }
    assert.equal(first.reads.length, 1, "a roster restart doesn't ask again")
    assert.equal(first.relists(), 1)
    // A passive lookup (the rail's heading match) is answered here, without the network.
    const request = first.reads[0]!
    await assert.rejects(first.sync.ask(request, "candidate", true), { message: PROJECT_SOURCE_STALE })
    assert.equal(first.reads.length, 1, "a passive lookup doesn't ask again")
    first.sync.close()
    await first.sync.answers.settled()

    // A host restart keeps the answer.
    const second = desktop(root, () => { throw new Error(PROJECT_SOURCE_STALE) })
    await second.ready()
    second.list([stale])
    await settle(second.reads, 1)
    assert.equal(second.reads.length, 0, "a restarted host doesn't ask about the refused placement")
    // The owner publishes again (a new generation): a new question, asked once.
    const moved = { ...stale, generation: 2 }
    second.list([moved])
    await settle(second.reads, 1)
    assert.equal(second.reads.length, 1)
    assert.equal(second.reads[0]!.source.generation, 2)
    second.sync.close()

    const asked = lines.filter(line => line.message === "asked a project's owner")
    assert.ok(asked.length >= 2)
    for (const line of asked) {
      assert.equal(line.fields?.outcome, "refused")
      assert.match(String(line.fields?.correlationId), /^[0-9a-f-]{36}$/, "each request names the correlation ID its owner logs")
      assert.equal(line.fields?.owner, owner)
    }
  } finally {
    stop()
    rmSync(root, { recursive: true, force: true })
  }
})

test("an owner still starting is asked again; it isn't a refusal", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "project-answers-")))
  try {
    let starting = true
    const reader = desktop(root, () => {
      if (starting) throw new Error(PROJECT_SOURCE_PENDING)
      return null
    })
    await reader.ready()
    const listed = row()
    reader.list([listed])
    await settle(reader.reads, 1)
    assert.equal(reader.reads.length, 1)
    const request = reader.reads[0]!
    assert.equal(reader.sync.answers.answer(request), undefined, "a pending owner isn't remembered as a refusal")
    assert.equal(reader.relists(), 0)
    starting = false
    assert.equal(await reader.sync.ask(request, "candidate", true), null)
    assert.equal(reader.reads.length, 2)
    reader.sync.close()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("turning project sync off or on makes every project a question again", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "project-answers-")))
  try {
    const answers = new ProjectAnswers(join(root, "answers.json"))
    const request = { source: { account, device: owner, session: "s", thread: "t", conversation: "c", generation: 1 }, folder: "/work/shop" }
    answers.remember(request, "refused")
    assert.equal(answers.answer(request), "refused")
    assert.equal(answers.answer({ ...request, folder: "/work/other" }), undefined)
    answers.forget()
    assert.equal(answers.answer(request), undefined)
    await answers.settled()
    assert.equal(new ProjectAnswers(join(root, "answers.json")).answer(request), undefined)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
