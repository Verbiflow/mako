import assert from "node:assert/strict"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { chooseRuntime } from "@mako/host/contracts/harness-runtimes"
import type { HarnessVersions } from "@mako/host/contracts/harness-versions"
import { readyForMove } from "@mako/host/conversations/move-arrival"
import { RuntimePins, type RuntimeKit } from "@mako/host/harnesses/runtime-pins"

/**
 * The build of each harness a cloud machine runs for a Thread: the image's where it and the device's read each other's
 * records, else the device's own, installed beside it and kept for as long as the machine has the Thread; the image's
 * again, saying why, where the device's can't run here. And a machine getting ready for a move chooses them from the
 * device's versions and answers once they're in place.
 */

const codex: HarnessVersions = {
  oldest: "0.142.0", tested: "0.173.0", interchangeable: { from: "0.165.0", through: "0.173.0", how: "fixture" },
  checked: { on: "2026-12-02", how: "fixture" }, feed: { npm: "@openai/codex" },
}

// The rule: interchangeable or the same, the image's; otherwise the device's, where it can be installed and Mako speaks it.
assert.deepEqual(chooseRuntime("codex", "0.173.0", codex, true), { kind: "image", harness: "codex", version: "0.173.0", why: "same" })
assert.deepEqual(chooseRuntime("codex", "0.168.0", codex, true), { kind: "image", harness: "codex", version: "0.173.0", why: "interchangeable" })
assert.deepEqual(chooseRuntime("codex", "codex-cli 0.150.0", codex, true), { kind: "pinned", harness: "codex", version: "0.150.0" }, "below the span: the device's own")
assert.deepEqual(chooseRuntime("codex", "0.175.0", codex, true), { kind: "pinned", harness: "codex", version: "0.175.0" }, "newer than anything measured: the device's own")
assert.equal(chooseRuntime("codex", "0.140.0", codex, true).kind, "fallback", "older than Mako speaks")
assert.deepEqual(chooseRuntime("cursor", "1.3.0", { ...codex, oldest: undefined, interchangeable: undefined, tested: "1.4.1" }, false), { kind: "fallback", harness: "cursor", version: "1.4.1", wanted: "1.3.0", why: "Mako can't install another build of it in the cloud" })
assert.deepEqual(chooseRuntime("codex", null, codex, true), { kind: "image", harness: "codex", version: "0.173.0", why: "unnamed" }, "a device that couldn't read its own runs the image's")

// A machine's pins: chosen once, installed into a folder of their own, kept across a restart, never changed after.
const root = await mkdtemp(join(tmpdir(), "mako-harness-runtimes-"))
try {
  const installs: string[] = []
  let failing = false
  const kit: RuntimeKit = {
    async install(version, dir) {
      installs.push(version)
      if (failing) throw new Error("the vendor no longer serves it")
      await writeFile(join(dir, "codex"), "#!/bin/sh\n")
      return "codex"
    },
    apply: (executable, env) => ({ ...env, CODEX_EXECUTABLE: executable }),
  }
  const options = { folder: join(root, "runtimes"), prebaked: [join(root, "prebaked")], versions: (harness: string) => (harness === "codex" ? codex : undefined), kit: (harness: string) => (harness === "codex" ? kit : undefined) }
  const pins = new RuntimePins(options)
  assert.deepEqual(pins.apply("codex", { PATH: "/bin" }), { PATH: "/bin" }, "nothing pinned: launches as they are")
  const chosen = await pins.choose({ codex: "0.150.0", claude: "2.1.334" })
  assert.deepEqual(chosen, { codex: { kind: "pinned", harness: "codex", version: "0.150.0" } }, "a harness with no declaration is left as it is")
  assert.deepEqual(installs, ["0.150.0"])
  assert.equal(pins.version("codex"), "0.150.0")
  assert.equal(pins.apply("codex", {}).CODEX_EXECUTABLE, join(root, "runtimes", "codex", "0.150.0", "codex"))
  assert.deepEqual(JSON.parse(await readFile(join(root, "runtimes", "codex", "0.150.0", "runtime.json"), "utf8")).executable, "codex")
  assert.deepEqual(await pins.choose({ codex: "0.160.0" }), chosen, "chosen once: a later ask keeps it")
  assert.deepEqual(installs, ["0.150.0"], "nothing installed again")

  const again = new RuntimePins(options)
  await again.prepared("codex")
  assert.equal(again.version("codex"), "0.150.0", "after a restart, the build in place is taken again")
  assert.deepEqual(installs, ["0.150.0"])

  // An image's prebaked build is taken without installing; one that can't be installed falls back to the image's.
  await rm(join(root, "runtimes"), { recursive: true })
  const prebaker = new RuntimePins({ ...options, folder: join(root, "prebaked") })
  await prebaker.install("codex", "0.160.0")
  const prebaked = new RuntimePins(options)
  assert.deepEqual(await prebaked.choose({ codex: "0.160.0" }), { codex: { kind: "pinned", harness: "codex", version: "0.160.0" } })
  assert.deepEqual(installs, ["0.150.0", "0.160.0"], "the prebaked build installed once, by the image")
  await rm(join(root, "runtimes"), { recursive: true })
  failing = true
  const failed = new RuntimePins(options)
  const fell = await failed.choose({ codex: "0.155.0" })
  assert.equal(fell.codex?.kind, "fallback")
  assert.match(fell.codex?.kind === "fallback" ? fell.codex.why : "", /couldn't be installed here: the vendor no longer serves it/)
  assert.equal(failed.version("codex"), undefined, "the image's runs")
  assert.deepEqual(failed.apply("codex", {}), {})

  // A Thread started in the cloud: the versions the account's devices run, from their sign-ins, chosen at a start.
  await rm(join(root, "runtimes"), { recursive: true })
  failing = false
  const started = new RuntimePins(options)
  await started.suggest({ codex: "0.151.0" })
  assert.equal(started.version("codex"), undefined, "nothing chosen until a start")
  await started.ensure("codex")
  assert.equal(started.version("codex"), "0.151.0", "the first start runs the device's build")
  await started.suggest({ codex: "0.170.0" })
  await started.ensure("codex")
  assert.equal(started.version("codex"), "0.151.0", "a newer sign-in's version never moves a Thread's build")
  await rm(join(root, "runtimes"), { recursive: true })
  const arriving = new RuntimePins(options)
  await arriving.suggest({ codex: "0.151.0" })
  await arriving.choose({ codex: "0.153.0" })
  await arriving.ensure("codex")
  assert.equal(arriving.version("codex"), "0.153.0", "a Thread that arrived runs its device's build, not the sign-in's")

  // A machine getting ready: it answers with the builds once they're in place, and the launches it reads ahead wait for them.
  await rm(join(root, "runtimes"), { recursive: true })
  const ready = new RuntimePins(options)
  const warmed: string[] = []
  const answer = await readyForMove({
    workspaceSettled: async () => ({ path: "/work/repo" }),
    warm: async (harness) => {
      warmed.push(`${harness} ${ready.version(harness) ?? "image"}`)
    },
    runtimes: ready,
  }, { folder: "/work/repo", harnesses: ["codex"], runtimes: { codex: "0.152.0" } })
  assert.deepEqual(answer.runtimes, { codex: { kind: "pinned", harness: "codex", version: "0.152.0" } })
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.deepEqual(warmed, ["codex 0.152.0"], "the harness's launch settings are read with the build it'll run")
} finally {
  await rm(root, { recursive: true, force: true })
}
console.log("PASS: a cloud machine runs the image's build of a harness where it and the device's read each other's records, the device's own otherwise, installed once beside the image's (or taken from what the image prebaked) and kept across a restart, and the image's again, saying why, where the device's can't run there; a Thread started in the cloud runs the version its account's device shared with its sign-in, chosen at its first start; a machine getting ready answers with the builds in place")
