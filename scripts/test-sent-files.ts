import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import type { AgentsStartInput } from "@mako/host/contracts/agent-tools"
import { withHostClient } from "@mako/host/base/host-client"
import { arrivedFiles, carriedFiles, filesToSend, tooMuchToCarry } from "@mako/host/conversations/sent-files"
import { AgentsWorld } from "./lib/agents-world.ts"

/*
 * Files that go with a brief or a message (`npm run test:sent-files`): what an agent may name, held to what it may
 * read, and that a Fin, its sibling and another Thread get them as a person's attachment, kept as they were sent.
 * Across two devices: `npm run test:fins-placed -- files`.
 */

const root = realpathSync(mkdtempSync(join(tmpdir(), "mako-sent-files-")))
// A 1x1 PNG.
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64")
try {
  const folder = join(root, "project")
  mkdirSync(folder)
  writeFileSync(join(folder, "shot.png"), PIXEL)
  writeFileSync(join(folder, "log.txt"), "line one\n")
  writeFileSync(join(folder, "logo.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>")
  writeFileSync(join(folder, ".env"), "TOKEN=placeholder\n")
  symlinkSync(join(homedir(), ".."), join(folder, "out"))
  const refused = async (path: string, tier: "ask" | "full" = "full") => {
    const files = await filesToSend([path], { cwd: folder, tier, folders: [] })
    return "refused" in files ? files.refused : undefined
  }
  const files = await filesToSend(["shot.png", "log.txt", "logo.svg", "log.txt"], { cwd: folder, tier: "ask", folders: [] })
  assert.ok(!("refused" in files))
  assert.deepEqual(files.map(({ name, mimeType, inlineImage }) => [name, mimeType, inlineImage]), [["shot.png", "image/png", true], ["log.txt", "text/plain", undefined], ["logo.svg", "application/octet-stream", undefined]], "a picture no harness reads as one goes as a file, and each path once")
  assert.match(await refused("missing.txt") ?? "", /no file at missing\.txt/)
  assert.match(await refused(folder) ?? "", /isn't a file/)
  assert.match(await refused(".env") ?? "", /holds keys or passwords/, "at full access too")
  const outside = "/etc/hosts"
  assert.equal(await refused(outside), undefined, "full access reads anywhere")
  assert.match(await refused(outside, "ask") ?? "", /outside this Thread's folder/)
  assert.match(await refused("out/../../../../etc/hosts", "ask") ?? "", /outside this Thread's folder|no file/, "links and dots resolve first")
  assert.match(tooMuchToCarry([{ name: "a", mimeType: "text/plain", size: 900_000 }], "Studio") ?? "", /879 KB: commit and push/)
  const carried = await carriedFiles(files.slice(0, 1))
  assert.deepEqual(arrivedFiles([{ ...carried[0]!, name: "../../x.png" }]), [{ name: "x.png", mimeType: "image/png", size: PIXEL.length, data: PIXEL.toString("base64") }], "what arrives names no path here")

  const world = new AgentsWorld({ root: join(root, "world"), script: (turn) => turn.text.includes("Look at slow") ? turn.world.hold(turn.conversation).then(() => "ok") : "ok" })
  const lead = await world.apex("claude", "full")
  const sent = (conversation: string) => world.live.snapshot(conversation)!.requests.at(-1)!.attachments
  const warned = (conversation: string) => /came with this: .*shot\.png\. Some models here get no picture/.test(world.live.snapshot(conversation)!.requests.at(-1)!.text)
  const start = async (name: string, more: Partial<AgentsStartInput>, by = lead) => {
    const answer = await world.agents.start(by.caller, { brief: { objective: `Look at ${name}` }, harness: "codex", name, clientKey: name, cwd: world.root, ...more })
    return answer
  }
  const none = await start("lost", { files: [join(folder, "missing.txt")] })
  assert.ok("refused" in none && /no file at/.test(none.why), "a path that can't go is said before anything starts")
  const looks = await start("looks", { files: [join(folder, "shot.png"), join(folder, "log.txt")] })
  assert.ok(!("refused" in looks) && looks.conversation, JSON.stringify(looks))
  const got = sent(looks.conversation)
  assert.deepEqual(got.map((file) => file.name), ["shot.png", "log.txt"])
  assert.ok(warned(looks.conversation), "a model that gets no picture is told one came")
  writeFileSync(join(folder, "log.txt"), "changed\n")
  assert.equal(readFileSync(got[1]!.path!, "utf8"), "line one\n", "kept as it was sent")
  assert.deepEqual(readFileSync(got[0]!.path!), PIXEL)

  // A message to a Fin, a Fin's to its sibling, and to another Thread; and a drain on another device's call still sends.
  await world.settle(200)
  const beside = await start("beside", {})
  assert.ok(!("refused" in beside) && beside.conversation)
  await world.settle(200)
  assert.ok(!("refused" in await world.agents.send(lead.caller, { to: "looks", text: "And this one.", files: [join(folder, "log.txt")], clientKey: "m" })))
  await world.settle(200)
  assert.deepEqual(sent(looks.conversation).map((file) => file.name), ["log.txt"])
  assert.ok(!warned(looks.conversation), "nothing is added where no picture went")
  const peer = await world.agents.send(world.caller(looks.conversation), { to: "fin:beside", text: "The shot.", files: [join(folder, "shot.png")], clientKey: "p" })
  assert.ok(!("refused" in peer), JSON.stringify(peer))
  await world.settle(200)
  assert.deepEqual(sent(beside.conversation).map((file) => file.name), ["shot.png"])
  assert.ok(warned(beside.conversation))
  const others = await world.apex("codex", "full")
  const other = world.store.journalPlacement(others.conversation)!.thread
  const handed = await world.agents.send(lead.caller, { to: `thread:${other}`, kind: "handoff", text: "Yours.", files: [join(folder, "shot.png")], clientKey: "t" })
  assert.ok(!("refused" in handed), JSON.stringify(handed))
  await world.settle(200)
  assert.deepEqual(sent(others.conversation).map((file) => file.name), ["shot.png"])
  assert.ok(warned(others.conversation))
  const relayed = await withHostClient("gateway:runtime:other", () => start("relayed", { files: [join(folder, "shot.png")] }))
  assert.ok(!("refused" in relayed) && relayed.conversation, JSON.stringify(relayed))
  assert.equal(sent(relayed.conversation).length, 1)
  await world.settle(200)

  // A start that waits reads its files as its turn comes; one that's gone by then is said, and nothing starts without it.
  const patient = await world.apex("claude", "full")
  const slow = await start("slow", {}, patient)
  assert.ok(!("refused" in slow) && slow.conversation, JSON.stringify(slow))
  writeFileSync(join(folder, "gone.txt"), "soon gone\n")
  for (const [name, file] of [["waits", "shot.png"], ["bereft", "gone.txt"]] as const) {
    const waiting = await start(name, { after: ["slow"], files: [join(folder, file)] }, patient)
    assert.ok(!("refused" in waiting) && !waiting.conversation, JSON.stringify(waiting))
  }
  rmSync(join(folder, "gone.txt"))
  world.release(slow.conversation)
  await world.settle(400, 20_000, "ignore")
  const children = world.store.edges().children(world.store.journalPlacement(patient.conversation)!.thread)
  assert.ok(children.some((edge) => edge.name === "waits"), "it started once the other finished")
  assert.deepEqual(sent(world.prompts.find((prompt) => prompt.text.includes("Look at waits"))!.conversation).map((file) => file.name), ["shot.png"])
  assert.ok(!children.some((edge) => edge.name === "bereft"), "never without what it was to read")
  for (const until = Date.now() + 10_000; !world.prompts.some((prompt) => prompt.conversation === patient.conversation && /no file at .*gone\.txt/i.test(prompt.text)); await new Promise((done) => setTimeout(done, 20))) assert.ok(Date.now() < until, "its lead hears why")
  await world.close()
} finally {
  rmSync(root, { recursive: true, force: true })
}
console.log("sent files: ok")
