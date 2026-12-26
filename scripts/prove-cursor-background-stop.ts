// Proves, live, that Stop ends a shell Cursor's SDK moved to the background, between turns and during one:
//   npx tsx --tsconfig tsconfig.app.json scripts/prove-cursor-background-stop.ts [--model <id>]
// SDK 1.7.0 keeps such a shell running past its run until the agent closes (a local run's `agentClosed`), so
// Mako's SDK child closes the agent on Stop and resumes it (`stopShells` in cursor/sdk/child.ts). This runs the
// child as Mako's driver does, from a private bundle, in a sandbox home, through the Cursor CLI's sign-in, and reads
// the processes under the child after each step. Its model answers for real, which spends usage: the default is
// the cheapest model Cursor offers by Mako's list prices. Between turns it Stops the child directly: the desk offers no
// Stop then, since Cursor's roster doesn't show these shells (`backgroundStop` is `unobserved` for that).
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { parseArgs, promisify } from "node:util"
import { build } from "esbuild"
import { cursorSdkSelection, cursorSdkStateRoot, normalizeCursorSdkModels } from "@mako/sessions"
import type { CursorSdkModelSelection } from "@mako/sessions/cursor-sdk-content"
import { makoUserRoot } from "@mako/sessions/mako-root"
import { readCursorCliApiKey } from "@mako/host/harnesses/cursor/sdk/cli-keychain"
import { CursorSdkClient } from "@mako/host/harnesses/cursor/sdk/client"
import type { SdkEvent } from "@mako/host/harnesses/cursor/sdk/wire"
import { sandboxed } from "./harness-sandbox.ts"
import { requireRealModels, shellApiKey } from "./lib/real-models.mjs"

requireRealModels("Cursor background Stop", "turns to Cursor's model on the person's Cursor account")
const { values } = parseArgs({ options: { model: { type: "string", default: "claude-haiku-5-5" } } })
const TURN_MS = 120_000
const run = promisify(execFile)

/** The commands of every process under `pid`, itself left out. */
async function descendants(pid: number): Promise<string[]> {
  const { stdout } = await run("ps", ["-axo", "pid=,ppid=,command="])
  const rows = stdout.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)
    return match ? [{ pid: Number(match[1]), ppid: Number(match[2]), command: match[3]! }] : []
  })
  const under = new Set([pid])
  for (let grew = true; grew;) {
    grew = false
    for (const row of rows) if (under.has(row.ppid) && !under.has(row.pid)) { under.add(row.pid); grew = true }
  }
  return rows.filter((row) => row.pid !== pid && under.has(row.pid)).map((row) => row.command)
}

const sleeping = (commands: string[], marker: string) => commands.filter((command) => command.includes(marker) || /(^|\/)sleep 3\d\d\b/.test(command))

const entry = join(process.cwd(), "node_modules", ".tmp", "prove-cursor-background-stop", "child.js")
await build({
  entryPoints: ["packages/host/src/harnesses/cursor/sdk/child.ts"], outfile: entry,
  bundle: true, platform: "node", format: "esm", packages: "external", target: "node22", logLevel: "warning",
})
const key = shellApiKey("CURSOR_API_KEY", "turns to Cursor's model on the person's Cursor account") || await readCursorCliApiKey()
assert.ok(key, "Cursor isn't signed in; run `cursor-agent login`")

await sandboxed("mako-prove-background-stop", "cursor", async (sandbox) => {
  const events: SdkEvent[] = []
  let turnDone = (_turn: string, _status: string) => {}
  let shellStarted = (_command: string) => {}
  const client = new CursorSdkClient({
    owner: "mako-prove-background-stop", cwd: sandbox.project, entry, execPath: process.execPath,
    env: { ...sandbox.env, CURSOR_API_KEY: key },
    onEvent: (event) => {
      events.push(event)
      if (event.event === "result") turnDone(event.turn, event.result.status)
      if (event.event === "message" && event.message.type === "tool_call" && event.message.name === "shell" && event.message.status === "running")
        shellStarted(JSON.stringify(event.message.args ?? {}))
    },
  })
  const turn = async (text: string, during?: (command: string) => boolean) => {
    const id = randomUUID()
    const done = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`the turn did not finish within ${TURN_MS / 1000}s`)), TURN_MS)
      turnDone = (ended, status) => {
        if (ended !== id) return
        clearTimeout(timer)
        resolve(status)
      }
    })
    let stopped: Promise<unknown> | undefined
    shellStarted = (command) => {
      if (stopped || !during?.(command)) return
      console.log(`  Stop during the turn, as ${command.slice(0, 120)} runs`)
      stopped = delay(3_000).then(async () => {
        console.log(`  under the child before Stop: ${JSON.stringify((await descendants(client.pid!)).filter((command) => command.length < 200))}`)
        await client.request("cancel", undefined)
      })
    }
    await client.request("send", { turn: id, text, model })
    const status = await done
    await stopped
    return status
  }
  let model: CursorSdkModelSelection | undefined
  try {
    const { sdkVersion } = await client.hello()
    const catalog = normalizeCursorSdkModels((await client.request("models", undefined)).models)
    model = cursorSdkSelection({ model: values.model }, catalog.models)?.selection
    assert.ok(model, `Cursor doesn't offer ${values.model} to this account`)
    const pid = client.pid
    assert.ok(pid)
    console.log(`@cursor/sdk ${sdkVersion}, model ${model.id}, child ${pid}`)
    await client.request("open", { strictStores: false, cwd: sandbox.project, stateRoot: cursorSdkStateRoot(makoUserRoot(sandbox.home)), agentId: randomUUID(), create: true, model })

    // Between turns: the shell outlives the turn that backgrounded it, and Stop with no turn running ends it.
    const first = `mako-bg-${randomUUID().slice(0, 8)}`
    const backgrounded = await turn(`Use your shell tool to run this exact command in the background, without waiting for it: \`sleep 300; echo ${first}\`. Then reply with the single word started.`)
    await delay(1_000)
    const after = sleeping(await descendants(pid), first)
    console.log(`turn 1 ${backgrounded}; under the child after it: ${JSON.stringify(after)}`)
    assert.ok(after.length, "the backgrounded shell is still running after its turn ended (SDK 1.7.0 keeps it)")
    const idleStop = performance.now()
    await client.request("cancel", undefined)
    console.log(`Stop between turns answered in ${Math.round(performance.now() - idleStop)} ms`)
    await delay(1_000)
    const afterStop = sleeping(await descendants(pid), first)
    console.log(`under the child after Stop: ${JSON.stringify(afterStop)}`)
    assert.deepEqual(afterStop, [], "Stop between turns ended the background shell")

    // The reopened agent goes on: the next turn runs and remembers the first.
    const second = `mako-bg-${randomUUID().slice(0, 8)}`
    const stoppedTurn = await turn(
      `Now run \`sleep 300; echo ${second}\` in the background with your shell tool, without waiting for it, and after that run \`sleep 45\` in the foreground and wait for it.`,
      (command) => command.includes("sleep 45") && !command.includes(second),
    )
    await delay(1_000)
    const afterRunningStop = sleeping(await descendants(pid), second)
    console.log(`turn 2 ${stoppedTurn}; under the child after Stop during it: ${JSON.stringify(afterRunningStop)}`)
    assert.equal(stoppedTurn, "cancelled", "Stop during the turn cancelled it")
    assert.deepEqual(afterRunningStop, [], "Stop during the turn ended the shell it backgrounded")

    const from = events.length
    const recalled = await turn("Reply with only the marker word the first command you ran in this conversation would have echoed.")
    // The reply streams as assistant messages of a few characters each.
    const said = events.slice(from).flatMap((event) => event.event === "message" && event.message.type === "assistant"
      ? event.message.message.content.flatMap((part) => part.type === "text" ? [part.text] : []) : []).join("")
    console.log(`turn 3 ${recalled}; it said ${said.slice(0, 400)}`)
    assert.equal(recalled, "finished", "the agent Stop reopened takes the next message")
    assert.ok(said.includes(first), "the reopened agent keeps its conversation")
  } finally {
    await client.close().catch(() => client.kill())
  }
})
console.log("Stop ended the background shells, between turns and during one, and the agent went on")
