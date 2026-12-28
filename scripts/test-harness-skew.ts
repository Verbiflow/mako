import assert from "node:assert/strict"
import type { CloudHarnesses } from "@mako/host/contracts/cloud-harnesses"
import { CloudImage, HarnessSkewLog, harnessSkew, skewText } from "@mako/host/conversations/harness-skew"
import type { InstalledRuntime } from "@mako/host/conversations/kept-resume"

/**
 * This Mac's harness builds beside the ones the cloud's machines run (`HarnessSkewLog`), as production met them: this
 * Mac on Codex 0.159.3, OpenCode 2.0.1 and Grok 1.0.46 against a cloud on 0.164.0, 2.1.4 and 1.0.70. Pinned builds are
 * the same on both only while both are on one Mako, and the image follows main, so a Mac on an older Mako differs.
 * The difference is named in the log by harness, once per image; it decides no move, which goes on either way.
 */
const cloud: CloudHarnesses = {
  image: "mako-machine-c3918df7b6f3",
  revision: "8ffdb27bb0de296e7fb484a91c9a1c6dcac939c0",
  harnesses: { claude: "2.1.310", codex: "0.164.0", cursor: "1.0.40", devin: "3000.11.205", grok: "1.0.70", opencode: "2.1.4" },
}
const here = new Map<string, InstalledRuntime>([
  ["codex", { version: "0.159.3", offer: { kind: "update", runtimeId: "codex", label: "Update with npm" } }],
  ["opencode", { version: "2.0.1", offer: { kind: "update", runtimeId: "opencode", label: "Update with npm" } }],
  ["grok", { version: "1.0.46", offer: { kind: "update", runtimeId: "grok", label: "Update Grok" } }],
  ["devin", { version: "3000.11.205", offer: { kind: "owner", owner: "Devin" } }],
  ["claude", { version: "2.1.310", offer: { kind: "owner", owner: "Mako" } }],
  ["cursor", { version: null, offer: { kind: "manual" } }],
])
const installed = (harness: string): InstalledRuntime => here.get(harness) ?? { version: null, offer: { kind: "manual" } }

// Only harnesses whose versions both sides know and differ, older or newer here.
{
  assert.deepEqual(harnessSkew(cloud, ["codex", "claude", "cursor", "devin", "seventh"], installed), [{ harness: "codex", here: "0.159.3", cloud: "0.164.0" }], "Claude Code and Devin are the cloud's builds; Cursor's here is unknown; the cloud doesn't run the seventh")
  const newer = harnessSkew(cloud, ["codex"], () => ({ version: "0.165.0", offer: { kind: "manual" } }))
  assert.equal(skewText(newer), "codex 0.165.0 here, 0.164.0 in the cloud", "a build here newer than the cloud's is named the same way")
}

// Named once per image and version here, each harness as a Thread moves on it.
{
  const said: Array<{ image: string; skew: string }> = []
  const log = new HarnessSkewLog({ image: async () => cloud, installed, skewed: (skew, there) => void said.push({ image: there.image, skew: skewText(skew) }) })
  assert.deepEqual(await log.said(["codex", "claude"]), [{ harness: "codex", here: "0.159.3", cloud: "0.164.0" }])
  assert.deepEqual(said, [{ image: cloud.image, skew: "codex 0.159.3 here, 0.164.0 in the cloud" }])
  await log.said(["codex"])
  assert.equal(said.length, 1, "said once for the image")
  await log.said(["grok", "opencode"])
  assert.deepEqual(said.slice(1), [{ image: cloud.image, skew: "grok 1.0.46 here, 1.0.70 in the cloud; opencode 2.0.1 here, 2.1.4 in the cloud" }])
  here.set("codex", { version: "0.164.0", offer: { kind: "manual" } })
  assert.deepEqual(await log.said(["codex"]), [], "the same build now: nothing to say")
  here.set("codex", { version: "0.159.3", offer: { kind: "manual" } })
}

// A cloud that doesn't say, a Mac signed out, and a read that fails each say nothing and throw nothing at the move.
{
  const said: string[] = []
  const skewed = (skew: readonly { harness: string }[]) => void said.push(skew.map((each) => each.harness).join())
  assert.deepEqual(await new HarnessSkewLog({ image: async () => null, installed, skewed }).said(["codex"]), [])
  const failing = new HarnessSkewLog({ image: async () => { throw new Error("The Mako cloud refused that.") }, installed, skewed })
  assert.doesNotThrow(() => failing.note(["codex"]), "a move hands the harnesses over and goes on")
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(said, [])
}

// The cloud's word on its image is asked once in a while, not once a Thread; a failed ask is asked again, and another
// account's isn't this one's.
{
  let now = 0, asked = 0, fails = false
  const account = () => ({ cloudHarnesses: async () => {
    asked += 1
    if (fails) throw new Error("The network connection was lost.")
    return { ...cloud, foreignFolder: ["codex"] }
  } })
  let signedIn: ReturnType<typeof account> | undefined
  const image = new CloudImage(() => signedIn, () => now)
  assert.equal(await image.read(), null, "signed out")
  signedIn = account()
  assert.deepEqual((await Promise.all([image.read(), image.read()])).map((each) => each?.foreignFolder), [["codex"], ["codex"]])
  assert.equal(asked, 1)
  now += 6 * 60_000
  fails = true
  await assert.rejects(image.read(), /connection was lost/)
  fails = false
  assert.deepEqual((await image.read())?.foreignFolder, ["codex"])
  assert.equal(asked, 3, "a new image is heard within minutes, a failure at once")
  signedIn = account()
  await image.read()
  assert.equal(asked, 4)
}

console.log("PASS: this Mac's harness builds beside the cloud's: a build older or newer than the image's named in the log by harness, once per image; nothing said for the same build or an unknown one; a cloud that doesn't say, or can't be read, says nothing and holds up no move")
