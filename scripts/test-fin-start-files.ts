import assert from "node:assert/strict"
import { createHash, randomUUID } from "node:crypto"
import { copyFileSync, realpathSync, writeFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { AgentsWorld } from "./lib/agents-world.ts"
import { testScratch } from "./lib/test-scratch.mjs"

/**
 * A picture named in a Fin's `files` reaches its agent with its bytes, through the store a real start keeps it in.
 *
 * The person's screenshot, attached to the Thread that started the Fin, is a file of that store already, named
 * `<digest>-<name>`. Passed on by its path, the store kept it where it was, and the read that gives the agent its bytes
 * looked for `<digest>-<digest>-<name>`: every such Fin failed before its first turn with "The saved image is
 * unavailable or changed" (2026-12-21). A copy of the same file elsewhere went through.
 *
 * A picture whose saved copy no longer matches what was kept doesn't fail the Fin either: it starts, and its brief says
 * which file couldn't be attached.
 */

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64")
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex")

// By its real path, as the host's data folder is: the files an agent names are resolved to theirs.
const world = new AgentsWorld({ root: realpathSync(testScratch("mako-fin-start-files-")), holdMs: 0, script: async () => "Looked." })
try {
  const apex = await world.apex("claude", "full")
  const shot = join(world.root, "Screen Shot.png")
  writeFileSync(shot, PNG)

  // The person attaches it to the Apex, held first as the desk's send does: the store keeps it as `<digest>-<name>`.
  const said = randomUUID()
  const attached = [{ name: basename(shot), mimeType: "image/png", path: shot, size: PNG.length }]
  await world.live.holdAttachments(said, attached)
  world.live.submit(apex.conversation, said, "Like this one.", attached)
  await world.settle(100, 15_000, "ignore")
  const kept = world.live.snapshot(apex.conversation)!.requests.find((request) => request.id === said)!.attachments[0]!
  assert.ok(kept.path && basename(kept.path).startsWith(`${digest(PNG)}-`), JSON.stringify(kept))
  const assets = dirname(kept.path)

  const start = async (name: string, files: string[]) => {
    const started = await world.agents.start(apex.caller, { brief: { objective: `Match ${name}.` }, harness: "claude", name, clientKey: name, cwd: world.root, files })
    assert.ok(!("refused" in started) && started.conversation, JSON.stringify(started))
    await world.settle(100, 15_000, "ignore")
    const prompt = world.prompts.find((each) => each.conversation === started.conversation)
    assert.ok(prompt, `${name} was never prompted: ${JSON.stringify(world.live.snapshot(started.conversation)?.requests)}`)
    return prompt
  }

  // The person's own file, by its path in the store, and a copy of it outside: each reaches the agent whole.
  for (const [name, path] of [["stored", kept.path], ["copied", join(world.root, "copy.png")]] as const) {
    if (name === "copied") copyFileSync(shot, path)
    const prompt = await start(name, [path])
    assert.equal(prompt.attachments.length, 1, JSON.stringify(prompt.attachments))
    assert.ok(Buffer.from(prompt.attachments[0]!.data ?? "", "base64").equals(PNG), `${name}: ${JSON.stringify({ ...prompt.attachments[0], data: prompt.attachments[0]!.data?.slice(0, 16) })}`)
    assert.doesNotMatch(prompt.text, /couldn't be attached/)
  }

  // A saved copy whose bytes no longer match the digest it was kept by: the Fin starts, and its brief names the file.
  const changed = join(assets, `${digest(Buffer.from("what was kept"))}-changed.png`)
  writeFileSync(changed, PNG)
  const prompt = await start("changed", [changed, shot])
  assert.match(prompt.text, /Couldn.t be attached: [0-9a-f]{64}-changed\.png \(its saved copy changed or is gone\)/)
  assert.deepEqual(prompt.attachments.map((file) => file.name), ["Screen Shot.png"], "the file that could be read still goes")
  assert.ok(Buffer.from(prompt.attachments[0]!.data ?? "", "base64").equals(PNG))
  console.log("PASS a picture in a Fin's files reaches its agent, from the store or outside it; one that changed is named in its brief and the Fin starts")
} finally {
  await world.close()
}
