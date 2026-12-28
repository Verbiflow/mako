// Background work drawn one way for every harness, from each harness's own calls (`scripts/fixtures/background-rows`,
// recorded by `prove:background-rows-live` from the real build against the scripted model, Cursor's from its stores):
// a command left running is one row named by its command, with its standing at the row's end, and every later read,
// input or stop of it folds into that row; an agent is one card with the same standing marks; a native spawn Mako
// refused reads as one that didn't start, never a failure. No row's words hold an internal handle. Static render
// through the production rows and the desk's own views, as the transcript draws them.
import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { renderToStaticMarkup } from "react-dom/server"
import { z } from "zod"
import { NativeAgentSchema } from "@mako/host/contracts/native-agents"
import { identifyTool, type ToolArguments } from "@mako/sessions/tool-identity"
import type { Entry } from "@mako/sessions/entries"
import { installBuiltins } from "../src/desk/builtins"
import { ToolRow } from "../src/components/transcript/tool-row"
import { workKit } from "../src/components/transcript/work-kit"
import { callReading, CommandBody, linksOf } from "../src/components/transcript/background-work"
import { backgroundWorkCode } from "../src/desk/pieces"
import { TranscriptSourceContext, TurnRunningContext } from "../src/components/transcript/source-context"
import { BackgroundLinksContext } from "../src/lib/background-links"
import { entriesToMessages } from "../src/lib/entry-messages"
import { pairTools, summarizeToolWork } from "../src/lib/tools"
import type { ChatMessage } from "../src/lib/types"
import { workHeadline } from "../src/lib/work-headline"

// The desk preloads its lazy panels when idle; a static render has no idle time.
// `whenIdle` reads the global, not `window`'s: without it the preload ran a moment later and imported the panel,
// whose `?worker` import only Vite resolves.
const noIdle = { requestIdleCallback: () => 0, cancelIdleCallback: () => undefined }
Object.assign(globalThis, noIdle)
Reflect.set(globalThis, "window", noIdle)
// Reading a piece of the window's code watches the network as a page would.
for (const name of ["addEventListener", "removeEventListener"]) Reflect.set(globalThis, name, () => undefined)
installBuiltins()
// The background work code, as a transcript has it once it has drawn.
await backgroundWorkCode.read()

// Run from the repository, bundled under node_modules/.tmp.
const FIXTURES = join(process.cwd(), "scripts", "fixtures", "background-rows")

const Fixture = z.object({
  harness: z.string(),
  source: z.string(),
  /** The turn's calls, in order, as the transcript holds them. */
  entries: z.array(z.object({ type: z.literal("tool"), id: z.string() }).loose()),
  agents: z.array(NativeAgentSchema).default([]),
  expect: z.object({
    /** The call that left a command running, and its command. */
    command: z.object({ call: z.string(), words: z.string() }).optional(),
    /** The calls that fold into the command's row, in order, with what each did. */
    folded: z.array(z.object({ call: z.string(), act: z.enum(["read", "input", "stop", "list"]) })).default([]),
    /** The standing the command's row ends on. */
    standing: z.string().optional(),
    /** The calls that stand as rows of their own though they act on background work (a list of every task). */
    alone: z.array(z.string()).default([]),
    /** The agent calls, and whether Mako's routing refused each. */
    agents: z.array(z.object({ call: z.string(), refused: z.boolean() })).default([]),
    /** What the turn's summary line says of this work, as the fold over it words it. */
    summary: z.string().optional(),
    /** Calls that list every background task, which say so in words. */
    lists: z.array(z.string()).default([]),
    /** Handles the harness named its work by: no row's words may hold one. */
    handles: z.array(z.string()).default([]),
  }),
})

/** The row's one line of words and its end, as text. */
function text(markup: string): string {
  return markup.replace(/<[^>]+>/g, " ").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim()
}

// A pending command can change while the later calls keep their identities.
function checkLiveLinks(provider: string, shell: string, inputsFor: (command: string) => ToolArguments, output: string, args: ToolArguments) {
  const message = (id: string, name: string, inputs: ToolArguments): ChatMessage => ({
    id, provider, role: "assistant",
    blocks: [{
      type: "toolCall", id, name, arguments: inputs, at: id === "run" ? 1 : 2,
      tool: identifyTool({ harness: provider, name, args: inputs }),
    }],
  })
  const command = (words: string) => message("run", shell, inputsFor(words))
  const first = message("first", output, args)
  const second = message("second", output, args)
  const before = linksOf([command("before"), first, second], [], undefined, workKit())
  assert.equal(before.names.get("first"), "before", provider)
  const after = command("after")
  const updated = linksOf([after, first, second], [], before, workKit())
  assert.equal(updated.names.get("first"), "after", provider)
  assert.deepEqual(updated, linksOf([after, first, second], [], undefined, workKit()))
  assert.equal(linksOf([command("after"), first, second], [], updated, workKit()), updated)
  const reordered = [after, second, first]
  assert.deepEqual(linksOf(reordered, [], updated, workKit()), linksOf(reordered, [], undefined, workKit()))
}

checkLiveLinks("codex", "exec_command", (cmd) => ({ cmd }), "write_stdin", { session_id: 17, chars: "" })
checkLiveLinks("claude", "Bash", (command) => ({ command }), "TaskOutput", { task_id: "task" })
checkLiveLinks("cursor", "shell", (command) => ({ command }), "AwaitShell", { shell_id: "88213" })
checkLiveLinks("devin", "exec", (command) => ({ command, shell_id: "task" }), "get_output", { shell_id: "task" })
checkLiveLinks("grok", "run_terminal_command", (command) => ({ command }), "get_command_or_subagent_output", { task_ids: ["task"] })
checkLiveLinks("antigravity", "run_command", (CommandLine) => ({ CommandLine }), "manage_task", { Action: "status", TaskId: "task" })

// OpenCode reports a handle without a later call to fold.
function shellWithHandle(handle: string): ChatMessage {
  return {
    id: "run", provider: "opencode", role: "assistant",
    blocks: [
      { type: "toolCall", id: "run", name: "shell", arguments: { command: "npm test" } },
      { type: "toolResult", id: "run", text: `Command moved to the background (shell ID: ${handle})` },
    ],
  }
}
const oldShell = linksOf([shellWithHandle("sh_old")], [], undefined, workKit())
const newShell = [shellWithHandle("sh_new")]
assert.equal(oldShell.handles.get("run"), "sh_old")
assert.deepEqual(linksOf(newShell, [], oldShell, workKit()), linksOf(newShell, [], undefined, workKit()))

function listMessage(id: string): ChatMessage {
  return { id, role: "assistant", provider: "antigravity", blocks: [{ type: "toolCall", id, name: "manage_task", arguments: { Action: "list" } }] }
}
const oldList = linksOf([listMessage("old")], [], undefined, workKit())
assert.equal(oldList.lists.get("old"), "command")
const replacement = [listMessage("new")]
assert.deepEqual(linksOf(replacement, [], oldList, workKit()), linksOf(replacement, [], undefined, workKit()))

const files = readdirSync(FIXTURES).filter((name) => name.endsWith(".json")).sort()
assert.ok(files.length >= 8, `a fixture per harness: ${files.join(", ")}`)
const lines: string[] = []
for (const file of files) {
  const fixture = Fixture.parse(JSON.parse(readFileSync(join(FIXTURES, file), "utf8")))
  const { harness, expect } = fixture
  // SAFETY: each fixture entry is a recorded transcript entry of the tool shape, checked for its type and id above.
  const entries = fixture.entries as Entry[]
  const { messages } = entriesToMessages(entries, { kind: "saved", provider: harness })
  const calls = messages.flatMap((message) => pairTools(message.blocks))
  const byEntry = (id: string) => {
    const found = calls.find((call) => call.id.endsWith(id))
    assert.ok(found, `${harness}: no call ${id} among ${calls.map((call) => call.id).join(", ")}`)
    return found
  }
  // The roster the turn left, as the host holds it.
  const links = linksOf(messages, fixture.agents, undefined, workKit())
  assert.equal(linksOf(messages, fixture.agents, links, workKit()), links, harness)
  const roster = fixture.agents.map((agent) => ({ ...agent, title: "Updated" }))
  assert.deepEqual(linksOf(messages, roster, links, workKit()), linksOf(messages, roster, undefined, workKit()), harness)
  const shown = calls.filter((call) => !links.into.has(call.id))
  const rows = new Map(shown.map((call) => [call.id, renderToStaticMarkup(
    <TranscriptSourceContext value={{ threadPath: "/fixture/thread" }}>
      <BackgroundLinksContext value={links}>
        <TurnRunningContext value={false}>
          <ToolRow call={call} />
        </TurnRunningContext>
      </BackgroundLinksContext>
    </TranscriptSourceContext>,
  )]))

  // The command is one row named by its command, its later calls folded in, its standing at its end.
  if (expect.command) {
    const origin = byEntry(expect.command.call)
    const row = rows.get(origin.id)
    assert.ok(row, `${harness}: the command's own row is drawn`)
    assert.ok(text(row).includes(expect.command.words), `${harness}: the command's row is named by its command: ${text(row)}`)
    assert.match(row, /data-work-standing="[^"]+"/, `${harness}: the command's row ends on its standing: ${text(row)}`)
    if (expect.standing) assert.match(row, new RegExp(`data-work-standing="${expect.standing}"`), `${harness}: the command stands ${expect.standing}: ${text(row)}`)
    const folded = links.acts.get(origin.id) ?? []
    assert.deepEqual(folded.map((each) => [each.call.id, each.act]), expect.folded.map((each) => [byEntry(each.call).id, each.act]), `${harness}: what folds into the command's row`)
    for (const each of expect.folded) assert.ok(!rows.has(byEntry(each.call).id), `${harness}: ${each.call} draws no row of its own`)
    const body = text(renderToStaticMarkup(
      <TranscriptSourceContext value={{ threadPath: "/fixture/thread" }}>
        <CommandBody call={origin} links={links} dense={false} kit={workKit()} Foreground={() => null} />
      </TranscriptSourceContext>,
    ))
    for (const handle of expect.handles) assert.ok(!body.includes(handle), `${harness}: the command's body holds no handle ${handle}: ${body}`)
    if (folded.length) assert.ok(/Read its output|Stopped it|Sent|Couldn't stop it|It had already finished/.test(body), `${harness}: the body says what later calls did: ${body}`)
  }
  for (const id of expect.alone) assert.ok(rows.has(byEntry(id).id), `${harness}: ${id} stands as a row of its own`)
  for (const id of expect.lists) assert.equal(text(rows.get(byEntry(id).id)!), "Listed background tasks", `${harness}: ${id} says what it did`)

  // The summary over the work counts what its rows show: a folded read or stop is the command's row, and a refused
  // spawn started no agent, in the words the turn's fold line says (`workHeadline`).
  const calm = (call: (typeof calls)[number]) => links.refused.has(call.id) || Boolean(links.acts.get(call.id)?.some((each) => each.act === "stop"))
  const work = summarizeToolWork(shown, harness, calm)
  // Every agent call drawn as an agent counts, a failed one too (its card says it failed); a refused one doesn't.
  const started = shown.filter((call) => call.tool.kind === "agent" && !links.refused.has(call.id)).length
  assert.equal(started, shown.filter((call) => call.tool.kind === "agent").length - expect.agents.filter((agent) => agent.refused).length, `${harness}: each refused spawn is known as refused`)
  assert.equal(work.agents, started, `${harness}: the summary counts ${started} agents started, not the refused`)
  assert.equal(work.tools, shown.length, `${harness}: the summary counts the rows drawn, the folded calls with their command`)
  const said = workHeadline(work).text
  if (expect.summary) assert.equal(said.toLowerCase(), expect.summary.toLowerCase(), `${harness}: the turn's summary`)

  // An agent is one card with the same marks; a refused spawn didn't start, and isn't a failure.
  for (const agent of expect.agents) {
    const call = byEntry(agent.call)
    const row = rows.get(call.id)!
    const reading = callReading(call, harness)
    assert.ok(reading && "starts" in reading && reading.starts === "agent", `${harness}: the agent call starts an agent`)
    if (agent.refused) {
      assert.match(row, /data-tool-refused/, `${harness}: the refused spawn reads as one that didn't start: ${text(row)}`)
      assert.ok(text(row).startsWith("Didn't start"), `${harness}: ${text(row)}`)
      assert.doesNotMatch(row, /text-negative/, `${harness}: a refused spawn isn't drawn as a failure`)
    } else assert.match(row, /data-work-standing="[^"]+"/, `${harness}: the agent's card ends on its standing: ${text(row)}`)
  }

  // No row's words hold a handle the harness named its work by.
  for (const [id, row] of rows)
    for (const handle of expect.handles) assert.ok(!text(row).includes(handle), `${harness}: row ${id} holds the handle ${handle}: ${text(row)}`)
  const command = expect.command ? `; ${expect.folded.length} folded into the command, which stands ${expect.standing ?? "as its roster says"}` : ""
  const alone = expect.alone.length ? `; ${expect.alone.length} standing alone, named by no handle` : ""
  lines.push(`${harness}: "${said}"; ${shown.length} rows of ${calls.length} calls${command}${alone}${expect.agents.map((agent) => `; agent ${agent.refused ? "refused calmly" : "with its standing"}`).join("")}`)
}

// A stop its harness fails because the work had already finished (agy's kill of a task that was DONE, 2026-12-08) asked
// for what was already so: folded into the command, it says so and the command stands completed; alone, its row ends
// "already finished". Neither is drawn as a failure, nor counted as one.
{
  const fixture = Fixture.parse(JSON.parse(readFileSync(join(FIXTURES, "antigravity-finished-kill.json"), "utf8")))
  // SAFETY: as above, recorded tool entries.
  const { messages } = entriesToMessages(fixture.entries as Entry[], { kind: "saved", provider: "antigravity" })
  const calls = messages.flatMap((message) => pairTools(message.blocks))
  const links = linksOf(messages, [], undefined, workKit())
  const [run, folded, alone] = ["call_run", "call_kill", "call_alone"].map((id) => calls.find((call) => call.id.endsWith(id))!)
  assert.ok(run && folded && alone)
  assert.deepEqual([...links.over].sort(), [folded.id, alone.id].sort(), "both kills found their task already finished")
  const draw = (call: typeof run) => renderToStaticMarkup(
    <TranscriptSourceContext value={{ threadPath: "/fixture/thread" }}>
      <BackgroundLinksContext value={links}>
        <TurnRunningContext value={false}>
          <ToolRow call={call} />
        </TurnRunningContext>
      </BackgroundLinksContext>
    </TranscriptSourceContext>,
  )
  const body = text(renderToStaticMarkup(
    <TranscriptSourceContext value={{ threadPath: "/fixture/thread" }}>
      <CommandBody call={run} links={links} dense={false} kit={workKit()} Foreground={() => null} />
    </TranscriptSourceContext>,
  ))
  assert.ok(body.includes("It had already finished") && !body.includes("Couldn't stop it"), `the command's body says its stop found it finished: ${body}`)
  const row = draw(run)
  const own = draw(alone)
  assert.match(own, /data-work-over/, `a kill alone ends "already finished": ${text(own)}`)
  assert.ok(text(own).endsWith("already finished"), text(own))
  for (const markup of [row, own]) assert.doesNotMatch(markup, /text-negative/, "and nothing of either is drawn as a failure")
  const work = summarizeToolWork(calls.filter((call) => !links.into.has(call.id)), "antigravity", (call) => links.over.has(call.id))
  assert.equal(work.failed, 0, "nor counted as one in the turn's summary")
  lines.push(`antigravity: a kill of a finished task folds as "It had already finished", the command completed; alone, it ends "already finished"; neither a failure`)
}

console.log(lines.join("\n"))
console.log(`Background rows: ${files.length} harnesses, each drawn the same way`)
