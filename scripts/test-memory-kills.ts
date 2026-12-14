import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { setTimeout as delay } from "node:timers/promises"
import { describeProviderFailure } from "@mako/host/contracts/provider-failure"
import { olderReadable, readStoredFailure, savedFailure } from "@mako/host/contracts/provider-failure-evidence"
import { requestsAfter, type LiveRequest } from "@mako/host/contracts/live-conversations"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import { hostReplyValue, hostSuccess } from "@mako/host/contracts/host-operations"
import { settleRequest } from "@mako/host/conversations/live-settlement"
import { hostSpawn } from "@mako/host/base/host-command"
import { CHILD_OOM_SCORE, oomKills, oomScore } from "@mako/host/base/memory-kills"
import { killedForMemory, MEMORY_KILL, spawnProviderProcess } from "@mako/host/harnesses/provider-process"

/**
 * When a Linux machine runs out of memory, the kernel ends an agent's process and not the host, and the Thread says
 * so (`npm run test:memory-kills`; docs/linux-device.md). Everywhere: the failure's words, its settlement (no
 * continuation of Mako's own) and its way to older builds. On Linux: every child the host starts asks to go first.
 * `MAKO_TEST_MEMORY_KILL=1` (the systemd container of `test:memory-kills-linux`, where a cgroup's limit makes it
 * safe) also fills a provider process's memory until the kernel ends it, and reads that back.
 */

// The words, as the failure row's headline and guidance say them.
const failure = describeProviderFailure("out-of-memory", "Claude Code")
assert.equal(failure.title, "This machine ran out of memory, and Linux stopped Claude Code")
assert.equal(failure.retriable, true, "the same message may work once there's memory again")

// A turn whose process Linux ended for memory fails with that kind, and isn't continued by Mako itself: the same work
// would likely fill the memory again. A process that exited for no known cause is continued, as before.
const request: LiveRequest = {
  id: "r1", text: "Run the whole test suite", attachments: [], status: "dispatching", createdAt: 1,
  nativeDelivery: { attemptId: "11111111-1111-4111-8111-111111111111", bindingId: "b", ownerEpoch: "e", evidence: { kind: "accepted", source: "native-response" } },
}
const session = (evidence: LiveSessionState["failureEvidence"], error: string): LiveSessionState => ({
  id: "c1", harness: "claude", cwd: "/work", status: "failed", connection: "disconnected", modes: [], currentMode: null, configOptions: [], error, failureEvidence: evidence,
})
const killed = settleRequest(request, session(MEMORY_KILL.evidence, MEMORY_KILL.message), false)
assert.equal(killed.status, "failed")
assert.equal(killed.failure, "out-of-memory")
assert.equal(killed.interruption, undefined, "no continuation of Mako's own")
const exited = settleRequest(request, session({ kind: "network", source: "host" }, "Claude Code exited with code 1"), false)
assert.equal(exited.interruption?.reason, "provider-exited", "an exit for no known cause is still continued")

// Builds from before the kind read it as `unknown`, with the exact kind beside it, which this build reads back.
const kept = { ...killed, ...savedFailure(killed.failure) }
assert.equal(kept.failure, "unknown")
assert.equal(readStoredFailure(kept).failure, "out-of-memory")
const sent = olderReadable(JSON.stringify({ requests: [killed] }))
assert.ok(!sent.includes('"failure":"out-of-memory"') && sent.includes('"exactFailure":"out-of-memory"'), sent)
assert.ok(sent.includes('"failureEvidence":{"kind":"unknown"'), "its evidence leads with a kind every build reads")
const heard = requestsAfter(undefined, { requests: JSON.parse(hostReplyValue(hostSuccess("op", sent))!).requests })!
assert.equal(heard[0]!.failure, "out-of-memory")
assert.deepEqual(heard[0]!.failureEvidence, MEMORY_KILL.evidence)

if (process.platform === "linux") {
  // Every child the host starts asks to be ended first, whatever the host's own score; its own children inherit it.
  const child = hostSpawn("/bin/sh", ["-c", "sleep 0.2; cat /proc/self/oom_score_adj; sleep 30"], { stdio: ["ignore", "pipe", "inherit"] })
  let said = ""
  child.stdout!.setEncoding("utf8").on("data", (text: string) => { said += text })
  await delay(600)
  const work = process.env.MAKO_CHILD_CGROUP
  if (work) {
    const group = (pid: number) => "/sys/fs/cgroup" + readFileSync(`/proc/${pid}/cgroup`, "utf8").trim().split("::")[1]
    assert.equal(group(child.pid!), work, "children run under the separate memory limit")
    assert.notEqual(group(process.pid), work, "the host keeps its own allocation")
  }
  assert.equal(oomScore(child.pid!), CHILD_OOM_SCORE, "the child")
  assert.equal(Number(said.trim()), CHILD_OOM_SCORE, "what it starts")
  assert.ok(oomScore("self")! < CHILD_OOM_SCORE, "the host keeps its own")
  child.kill("SIGKILL")
  assert.ok(Number.isInteger(oomKills()), "the kernel counts its kills here")

  // A provider process Mako ends with SIGKILL itself is no memory kill.
  const ended = spawnProviderProcess("/bin/sleep", ["30"], {})
  const gone = new Promise((resolve) => ended.once("exit", resolve))
  ended.kill("SIGKILL")
  await gone
  assert.equal(killedForMemory(ended), false, "Mako's own SIGKILL")

  if (process.env.MAKO_TEST_MEMORY_KILL === "1") {
    // A provider process that fills the memory of the cgroup the host runs in is the kernel's choice, not the host.
    const before = oomKills()!
    const hog = spawnProviderProcess(process.execPath, ["-e", "const kept = []; setInterval(() => { kept.push(Buffer.alloc(32 * 1024 * 1024, 1)) }, 20)"], {})
    const [, signal] = await new Promise<[number | null, NodeJS.Signals | null]>((resolve) => hog.once("exit", (code, why) => resolve([code, why])))
    await delay(50)
    assert.equal(signal, "SIGKILL", "the kernel ended it")
    assert.ok(oomKills()! > before, "and counted it")
    assert.equal(killedForMemory(hog), true, "Mako reads it as a memory kill")
    console.log(`memory kill: the provider process (score ${CHILD_OOM_SCORE}) was ended, the host (score ${oomScore("self")}) went on`)
  }
}

console.log(`memory kills: "${failure.title}", failed for the person to continue, unknown with the exact kind to older builds${process.platform === "linux" ? `; children here ask to go first (${CHILD_OOM_SCORE})` : ""}`)
// As a service's stand-in host (`test:memory-kills-linux`): say how it went, and stay up, so its unit is read after.
if (process.env.MAKO_TEST_RESULT) {
  writeFileSync(process.env.MAKO_TEST_RESULT, JSON.stringify({ passed: true, hostScore: oomScore("self"), pid: process.pid }))
  setInterval(() => undefined, 60_000)
} else process.exit(0)
