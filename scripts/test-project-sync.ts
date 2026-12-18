import assert from "node:assert/strict"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AdmissionRefusedError, RuntimeDisconnectedError } from "@mako/host/contracts/host-connection"
import { followHostLog, type HostLogLine } from "@mako/host/base/host-log"
import { ProjectLinks } from "@mako/host/conversations/project-links"
import { ProjectSync } from "@mako/host/conversations/project-sync"
import { PlacedCheckouts } from "@mako/host/conversations/placed-checkouts"
import { projectOrigins } from "@mako/host/conversations/synced-project"
import { dirtyCheckout, init, LocalGit, source } from "./lib/synced-project.js"

const root = realpathSync(mkdtempSync(join(tmpdir(), "project-sync-")))
const lines: HostLogLine[] = []
const stop = followHostLog(line => { if (line.scope === "project-sync") lines.push(line) })
try {
  const git = new LocalGit()
  const projects = join(root, "projects")
  const local = join(projects, "shop")
  const request = { source, folder: join(root, "shop") }
  for (const folder of [local, request.folder]) for (const path of ["web", "api"]) init(folder, path)
  const intact = dirtyCheckout(join(local, "api"))
  const repositories = await projectOrigins(git, request.folder)
  const placement = new PlacedCheckouts({ git, projects, known: () => [] })
  const scope = { account: source.account, device: "this", roots: [{ device: source.device, folder: request.folder }] }
  let connected = true
  let subscriptions = 0
  let emitted = 0
  let reads = 0
  let read = async () => ({ sync: repositories })
  const links = new ProjectLinks(root)
  const sync = new ProjectSync({
    git,
    // SAFETY: only these fields of the connected desktop are used by sync.
    account: () => ({ status: "signed-in", connection: connected ? "connected" : "offline", account: { id: source.account }, device: { id: scope.device } }) as never,
    watch() {
      subscriptions++
      return () => { subscriptions-- }
    },
    folders: () => [],
    destination: async () => scope.device,
    current: async () => true,
    read: async (_, mode) => {
      assert.equal(mode, "sync")
      reads++
      return read()
    },
    changed: conversation => { assert.equal(conversation, source.conversation); emitted++ },
  }, links, placement)

  try {
    sync.refresh()
    sync.refresh()
    assert.equal(subscriptions, 1)
    assert.equal(await sync.prepare(request), local)
    assert.equal(emitted, 1)
    assert.equal(await sync.setting(scope, false), false)
    assert.equal(await new ProjectLinks(root).sync(scope), false)
    await assert.rejects(sync.setting({ ...scope, device: "replaced" }, true))
    const before = reads
    await assert.rejects(sync.prepare(request), /sync stopped/)
    assert.equal(before, reads)
    await sync.setting(scope, true)
    const retries: string[] = []
    for (const failure of [new AdmissionRefusedError(), new RuntimeDisconnectedError(true), new RuntimeDisconnectedError(false)]) {
      read = async () => { throw failure }
      assert.equal(await sync.prepare(request, {
        current: () => true, signal: new AbortController().signal, retry: reason => retries.push(reason),
      }), undefined)
    }
    assert.deepEqual(retries, ["connection"], "only a known pre-delivery loss can schedule another attempt")
    const entered = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    read = async () => {
      entered.resolve()
      await resume.promise
      return { sync: repositories }
    }
    const checking = sync.prepare(request).catch(() => undefined)
    await entered.promise
    const pending = links.signal()
    const off = sync.setting(scope, false)
    assert.equal(pending.aborted, true, "the worktree and project gates close before the write")
    await off
    assert.equal(links.signal().aborted, false)
    assert.equal(await links.enabled(source.account, scope.device, source.device, request.folder), false)
    resume.resolve()
    assert.equal(await checking, undefined)
    connected = false
    sync.refresh()
    assert.equal(subscriptions, 0)
    assert.equal(await sync.prepare(request), undefined)
    assert.equal(emitted, 1)
    for (const [stage, outcome, reason] of [
      ["reuse", "ok"], ["prepare", "ok"], ["placement", "skipped", "opt-out"],
      ["owner", "deferred", "owner-offline"], ["owner", "skipped", "unconfirmed"], ["prepare", "skipped", "offline"],
    ]) assert.ok(lines.some(({ fields }) => fields?.stage === stage && fields?.outcome === outcome && fields?.reason === reason), stage)
    assert.ok(!JSON.stringify(lines).includes(root))
    assert.doesNotMatch(JSON.stringify(lines), /shop|example|github|person|conversation/i)
    intact()
    assert.deepEqual(git.blocked, [])
    console.log("Verified local reuse, offline, restart and opt-out during owner read", { reads, calls: git.calls, emitted })
  } finally {
    sync.close()
  }
} finally {
  stop()
  rmSync(root, { recursive: true, force: true })
}
