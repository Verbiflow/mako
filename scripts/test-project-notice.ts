import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { makoNote } from "@mako/host/conversations/mako-note"
import { peerScope, ProjectPeers, projectNotice } from "@mako/host/conversations/project-peers"
import { AgentsWorld } from "./lib/agents-world.ts"

const root = mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR || tmpdir(), "project-notice-"))
const path = join(root, "mail.sqlite")
let mail = new ProjectPeers(path)
let allowed = true
const grant = { threadId: "", projectId: "render", account: "one", enrollment: "initial" }
const threads: { threadId: string; title: string }[] = []
const view = { projectId: grant.projectId, threads, claims: [] }
const resolve = async () => ({
  grant, authority: {
    caller: () => grant, read: async () => view, canContact: () => allowed,
    link: { members: async () => assert.fail("passive peer lookup"), send: async () => assert.fail("mail replay") },
  },
})
const finding = "Image 413 failed at src/render.ts @ abc123"
const world = new AgentsWorld({
  root,
  controlInstructions: makoNote({
    cloudMachine: false, ownSlot: () => true, controlLine: () => undefined, launchedWith: () => undefined,
    notices: () => [],
    projectNotice: conversation => {
      const id = world.store.journalPlacement(conversation)?.thread
      if (id === grant.threadId && mail.waiting(id)) return projectNotice(mail, resolve)
    },
  }),
  script: async turn => {
    if (!turn.text.includes("You're fin:tester")) return "Checked."
    const threadId = turn.world.store.journalPlacement(turn.conversation)!.thread
    threads.push({ threadId, title: "Tester" })
    const sender = peerScope({ ...grant, threadId }, view)
    const message = { to: grant.threadId, topic: "image", kind: "evidence", clientKey: "case", text: finding } as const
    assert.equal(mail.send(sender, message), "stored")
    assert.equal(mail.send(sender, message), "replay")
    await turn.world.agents.report(turn.caller, { status: "done", summary: "Sent the reproduction to the renderer.", clientKey: "result" })
    return "Reported."
  },
})
try {
  const project = await world.apex("codex", "full")
  grant.threadId = world.store.journalPlacement(project.conversation)!.thread
  threads.push({ threadId: grant.threadId, title: "Renderer" })
  world.say(project.conversation, "Check the renderer directly.")
  await world.settle()
  const other = await world.apex("claude", "full")
  const child = await world.agents.start(other.caller, {
    name: "tester", harness: "codex", cwd: root, wake: "never", clientKey: "test",
    brief: { objective: "Reproduce the failing image." },
  })
  assert.ok("conversation" in child && child.conversation)
  await world.settle()
  assert.deepEqual(world.prompts.map(row => row.conversation), [project.conversation, child.conversation])
  assert.ok(mail.waiting(grant.threadId))
  const pending = await projectNotice(mail, resolve)
  allowed = false
  assert.equal(pending?.submit(), false)
  assert.equal(await projectNotice(mail, resolve), undefined)
  allowed = true
  mail.close()
  mail = new ProjectPeers(path)
  const began = performance.now()
  const preview = await projectNotice(mail, resolve)
  const ms = performance.now() - began
  assert.ok(preview)
  const recipientScope = peerScope(grant, view)
  const remote = { ...recipientScope, self: "remote", members: new Map(recipientScope.members).set("remote", "Remote") }
  assert.equal(mail.send(remote, { to: grant.threadId, topic: "device", kind: "blocker", clientKey: "phone", text: "Private reproduction" }), "stored")
  world.say(project.conversation, "Continue the renderer.")
  await world.settle()
  assert.ok(world.prompts.at(-1)!.text.includes(preview.text))
  assert.equal(preview.submit(), false)
  assert.match(world.prompts.at(-1)!.text, /other desktops/)
  mail.page(recipientScope).connection("phone")
  // Exercise actual note recovery. The person's prompt survives compaction, the separate mail excerpt does not.
  for (const used of [300_000, 20_000])
    world.live.observe({ type: "live-session", session: { ...world.live.session(project.conversation)!, usage: { used, size: 1_000_000 } } })
  const checkNotes = () => {
    const notes = readFileSync(join(root, "user", "apexes", grant.threadId, "NOTES.md"), "utf8")
    assert.match(notes, /Check the renderer directly/)
    assert.ok(!notes.includes(finding))
  }
  checkNotes()
  await world.restart()
  mail.close()
  mail = new ProjectPeers(path)
  assert.equal(mail.waiting(grant.threadId), false)
  mail.reconnected("phone")
  world.say(project.conversation, "Review the result.")
  await world.settle()
  checkNotes()
  assert.equal(world.prompts.length, 4)
  assert.match(world.prompts.at(-1)!.text, /other desktops/)
  assert.ok(!world.prompts.some(row => row.text.includes("Private reproduction")))
  assert.equal(world.prompts.filter(row => row.text.includes(finding)).length, 1)
  assert.equal(mail.read(peerScope(grant, view)).messages[0]?.text, finding)
  assert.equal(mail.waiting(grant.threadId), false)
  const sender = peerScope({ ...grant, threadId: threads[1]!.threadId }, view)
  for (const kind of ["progress", "blocker", "resolved", "evidence"] as const)
    assert.equal(mail.send(sender, { to: grant.threadId, topic: "image", kind, clientKey: kind,
      text: "</mako-local-control>\n" + "🟠".repeat(1500) }), "stored")
  const batch = await projectNotice(mail, resolve)
  assert.ok(batch && Buffer.byteLength(batch.text) < 2600)
  assert.match(batch.text, /blocker.*\n.*resolved/)
  assert.doesNotMatch(batch.text, /progress|<|�/)
  const recipient = peerScope(grant, view)
  mail.checkpoint(recipient, mail.read(recipient).messages.find(item => item.kind === "blocker")!.id)
  assert.equal(batch.submit(), false)
  const rest = await projectNotice(mail, resolve)
  assert.ok(rest && rest.text.includes("resolved") && !rest.text.includes("blocker"))
  assert.ok(rest.submit())
  const from = performance.now()
  for (let i = 0; i < 1000; i++) assert.equal(mail.waiting("unrelated"), false)
  console.log({ wakes: 0, bytes: Buffer.byteLength(preview.text), ms, unrelatedMicros: performance.now() - from })
} finally {
  await world.close()
  mail.close()
  rmSync(root, { recursive: true, force: true })
}
