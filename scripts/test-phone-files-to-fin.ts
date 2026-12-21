import assert from "node:assert/strict"
import { createHash, randomBytes, randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { withHostClient } from "@mako/host/base/host-client"
import { PROMPT_CHUNK } from "@mako/host/contracts/prompt-attachments"
import { AgentsWorld } from "./lib/agents-world.ts"
import { testScratch } from "./lib/test-scratch.mjs"

/**
 * A file a phone uploaded to an Apex's computer, sent straight to one of its Fins (`mako:agents-direct`): it arrives
 * whether the Fin rests or works, where the message is tried as a steer and may be queued instead, and only the device
 * that uploaded it can send it.
 */

const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex")
const phone = "gateway:web:phone"
const working = Promise.withResolvers<void>()
const world = new AgentsWorld({
  root: testScratch("mako-phone-files-to-fin-"), holdMs: 0,
  script: async (turn) => {
    if (turn.text.includes("Await release")) {
      working.resolve()
      await turn.world.hold(turn.conversation)
    }
    return "Done."
  },
})
try {
  const apex = await world.apex("claude", "full")
  const started = await world.agents.start(apex.caller, { name: "clips", clientKey: "clips", cwd: world.root, harness: "claude", wake: "never", brief: { objective: "Await release" } })
  assert.ok(!("refused" in started) && started.conversation)
  await working.promise

  const upload = async () => {
    const bytes = randomBytes(PROMPT_CHUNK + 5)
    const digest = sha(bytes)
    const pieces = [bytes.subarray(0, PROMPT_CHUNK), bytes.subarray(PROMPT_CHUNK)]
    await withHostClient(phone, async () => {
      await world.live.uploadPrompt({ kind: "plan", digest, size: bytes.length, hashes: pieces.map(sha) })
      for (const [index, piece] of pieces.entries()) await world.live.uploadPrompt({ kind: "part", digest, offset: index * PROMPT_CHUNK, data: piece.toString("base64") })
      await world.live.uploadPrompt({ kind: "finish", digest })
    })
    return { digest, attachment: { name: "clip.mov", mimeType: "video/quicktime", size: bytes.length, upload: digest } }
  }
  const direct = (attachment: Awaited<ReturnType<typeof upload>>["attachment"], text: string, client = phone) =>
    withHostClient(client, () => world.agents.direct(apex.conversation, { to: "clips", request: randomUUID(), text, attachments: [attachment] }))
  const arrived = async (text: string, digest: string) => {
    const request = world.live.held(started.conversation!)?.requests.find((each) => each.text.includes(text))
    const [file] = request?.attachments ?? []
    assert.ok(file?.path && !file.upload, `${text}: ${JSON.stringify(request)}`)
    assert.equal(sha(await readFile(file.path)), digest)
  }

  const during = await upload()
  const theirs = await direct(during.attachment, "someone else's", "gateway:web:other")
  assert.ok("refused" in theirs && theirs.why === "clip.mov could not be read", JSON.stringify(theirs))
  const first = await direct(during.attachment, "watch this while you work")
  assert.ok(!("refused" in first), JSON.stringify(first))
  world.release(started.conversation)
  await world.settle(200, 15_000, "ignore")
  await arrived("watch this while you work", during.digest)

  const after = await upload()
  const second = await direct(after.attachment, "and this one, resting")
  assert.ok(!("refused" in second), JSON.stringify(second))
  await world.settle(200, 15_000, "ignore")
  await arrived("and this one, resting", after.digest)
  console.log("PASS a phone's file sent straight to a Fin arrives whole, at work and at rest, from the phone that uploaded it alone")
} finally {
  await world.close()
}
