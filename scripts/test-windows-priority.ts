import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { constants, getPriority, setPriority, tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { z } from "zod"
import { atNormalPriority, belowMako } from "@mako/host/base/background-priority"
import { hostSpawn, hostSpawnTree } from "@mako/host/base/host-command"
import { nodeHostExit, takePredecessor } from "@mako/host/base/host-lifecycle"
import { onWindows } from "@mako/host/base/platform"
import { windowsHelper } from "@mako/host/base/windows-helper"

/**
 * Mako above what its agents run, on Windows (`npm run test:windows-priority`): a host started below normal, as one
 * was from an agent's shell, comes up at normal, so does the host it starts in its place, and a provider and what
 * that starts run a class below both. Elsewhere nothing changes.
 */

const { PRIORITY_NORMAL: NORMAL, PRIORITY_BELOW_NORMAL: BELOW } = constants.priority
/** The numbers a process prints, a line each, until it has said `count`. */
const said = (child: { stdout: NodeJS.ReadableStream | null }, count: number) => new Promise<number[]>((resolve, reject) => {
  let text = ""
  child.stdout!.on("data", (chunk: Buffer) => {
    text += chunk.toString()
    const lines = text.trim().split(/\s+/)
    if (lines.length >= count && /\s$/.test(text)) resolve(lines.map(Number))
  })
  child.stdout!.on("end", () => reject(new Error(`it said ${text}`)))
})
/** A process that says its class, and that of one it starts itself. */
const TREE = "const os=require('node:os');console.log(os.getPriority());if(process.argv[1]!=='leaf')require('node:child_process').spawn(process.execPath,['-e',process.env.TREE,'leaf'],{stdio:['ignore','inherit','ignore']})"
const env = { ...process.env, TREE }

/** What each host reports, in order. */
const Priorities = z.array(z.number())

const report = process.env.MAKO_PRIORITY_REPORT
if (report) {
  const successor = takePredecessor() !== undefined
  const started = getPriority()
  atNormalPriority()
  const provider = await said(hostSpawnTree(process.execPath, ["-e", TREE], { env, stdio: ["ignore", "pipe", "ignore"] }), 2)
  const command = hostSpawn(process.execPath, ["-e", `process.stdin.once('data',()=>{${TREE}})`], { env, stdio: ["pipe", "pipe", "ignore"] })
  belowMako(command.pid)
  command.stdin.end("go\n")
  appendFileSync(report, `${JSON.stringify([started, getPriority(), ...provider, ...await said(command, 2)])}\n`)
  // As a host restarts itself: the next one takes this one's class.
  nodeHostExit()(0, !successor)
} else if (onWindows()) {
  assert.ok(windowsHelper(), "the helper is built (node scripts/build-windows-helper.mjs)")
  const scratch = mkdtempSync(join(tmpdir(), "mako-priority-"))
  try {
    const file = join(scratch, "report")
    writeFileSync(file, "")
    setPriority(BELOW)
    spawn(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url)], { env: { ...process.env, MAKO_PRIORITY_REPORT: file }, stdio: "inherit" })
    const hosts = () => readFileSync(file, "utf8").split("\n").filter(Boolean)
    for (const until = Date.now() + 30_000; hosts().length < 2; await delay(100)) assert.ok(Date.now() < until, `both hosts said how they run: ${hosts().join(" ")}`)
    const [first, next] = hosts().map((line) => Priorities.parse(JSON.parse(line)))
    // Each host: as it was started, then itself, a provider and what that starts, a command and what that starts.
    assert.deepEqual(first, [BELOW, NORMAL, BELOW, BELOW, BELOW, BELOW], "a host started below normal comes up at normal, with what agents run below it")
    assert.deepEqual(next, [NORMAL, NORMAL, BELOW, BELOW, BELOW, BELOW], "and so does the host it starts in its place")
  } finally {
    rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
  console.log("PASS: on Windows, Mako runs at normal priority and what its agents run a class below, however it was started")
} else {
  const before = getPriority()
  atNormalPriority()
  belowMako(process.pid)
  assert.equal(getPriority(), before)
  console.log("PASS: elsewhere no priority changes")
}
