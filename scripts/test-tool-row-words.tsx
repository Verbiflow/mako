// A tool row's words are one line: whatever a view puts in them (its summary)
// is inline content, which the row truncates as one. A box among them (a
// flex or block element) breaks the line in two, and in a row of fixed
// height the second line draws over the row below. Static render through
// the production row and the desk's own views, for every harness's sample
// calls, settled and running. Then the fixture turn of every tool of Mako's
// own server and the row facts (`tool-words-fixture.ts`), row by row.
import assert from "node:assert/strict"
import { renderToStaticMarkup } from "react-dom/server"
import type { Entry } from "@mako/sessions/entries"
import { installBuiltins } from "../src/desk/builtins"
import { FailedFoot, Output, ToolRow } from "../src/components/transcript/tool-row"
import { ToolKindStrip } from "../src/components/transcript/tool-views"
import { ChatStyleContext } from "../src/components/transcript/chat-style"
import { toolArgumentLines } from "../src/lib/tools"
import { HarnessContext, TranscriptSourceContext, TurnRunningContext } from "../src/components/transcript/source-context"
import { entriesToMessages } from "../src/lib/entry-messages"
import { pairTools, summarizeToolWork } from "../src/lib/tools"
import { HARNESS_TOOL_SAMPLES } from "../src/dev/harness-tool-samples"
import { wordsBlocks } from "../src/dev/tool-words-fixture"
import { workHeadline } from "../src/lib/work-headline"
import { programErrorText } from "../packages/control/src/program/runtime"
import { driveRefusal } from "../packages/control-runtime/src/native-drive"

// The desk preloads its lazy panels when idle; a static render has no idle time.
// `whenIdle` reads the global, not `window`'s: without it the preload ran a moment later and imported the panel,
// whose `?worker` import only Vite resolves.
const noIdle = { requestIdleCallback: () => 0, cancelIdleCallback: () => undefined }
Object.assign(globalThis, noIdle)
Reflect.set(globalThis, "window", noIdle)
installBuiltins()

/** Tags and classes that lay out as a box rather than flowing in a line of text. */
const BOX_TAG = /<(div|p|ul|ol|li|pre|table|section|h[1-6])[\s>]/
const BOX_CLASS = new Set(["flex", "inline-flex", "grid", "inline-grid", "block", "inline-block", "table", "flow-root"])

/** The elements directly inside the row's line in `markup` (its first `<button>`, or its plain element), each as its markup. */
function buttonChildren(markup: string): string[] {
  const tags = /<(\/?)([a-z][a-z0-9-]*)[^>]*?(\/?)>/g
  const children: string[] = []
  let depth = 0
  let start = -1
  // A row that opens is a button; one with nothing to open (a read, a search) is the same line in a plain element.
  const plain = markup.search(/<div[^>]*data-tool-plain/)
  const button = markup.indexOf("<button")
  const root = plain >= 0 && (button < 0 || plain < button) ? "div" : "button"
  tags.lastIndex = root === "div" ? plain : button
  for (let tag = tags.exec(markup); tag; tag = tags.exec(markup)) {
    const [whole, closing, name, selfClosing] = tag
    if (!closing && !selfClosing) {
      if (depth === 1) start = tag.index
      depth += 1
    } else if (closing) {
      depth -= 1
      if (depth === 0 && name === root) break
      if (depth === 1) children.push(markup.slice(start, tag.index + whole.length))
    } else if (depth === 1) children.push(whole)
  }
  return children
}

/** What the row's words hold: the inside of the element after the glyph's slot, which is the row's one line. */
function words(markup: string): string {
  const line = buttonChildren(markup)[1]
  assert.ok(line?.includes("truncate"), `the row's words are its truncating line: ${line}`)
  return line.slice(line.indexOf(">") + 1, line.lastIndexOf("</"))
}

let checked = 0
for (const [index, sample] of HARNESS_TOOL_SAMPLES.entries()) {
  if (!sample.source.name) continue
  const entry: Entry = { type: "tool", id: `call-${index}`, name: sample.source.name, input: sample.source.input, output: "ok" }
  for (const running of [false, true]) {
    const messages = entriesToMessages([running ? { ...entry, status: "running", output: undefined } : entry], { kind: "live", running, provider: sample.source.harness })
    const call = pairTools(messages.messages[0]!.blocks)[0]!
    const markup = renderToStaticMarkup(
      <TranscriptSourceContext value={{ threadPath: "/fixture/thread" }}>
        <TurnRunningContext value={running}>
          <ToolRow call={call} />
        </TurnRunningContext>
      </TranscriptSourceContext>
    )
    const said = words(markup)
    const label: string = `${sample.source.harness} ${sample.source.name} ${running ? "running" : "settled"}`
    assert.doesNotMatch(said, BOX_TAG, `${label}: a box among the row's words: ${said}`)
    for (const [, classes] of said.matchAll(/class="([^"]*)"/g))
      assert.deepEqual(classes!.split(/\s+/).filter((name) => BOX_CLASS.has(name)), [], `${label}: a box among the row's words: ${said}`)
    checked += 1
  }
}
assert.ok(checked > 100, `only ${checked} rows were checked`)
console.log(`Tool row words: ${checked} rows, settled and running, each one line of inline words`)

// The fixture's turn of every tool of Mako's own server and the row facts (`tool-words-fixture.ts`), as its rows draw
// it: each says what the call did, in Mako's words, with a failed command's exit, a read's range and an edit's size,
// none naming the `mako` server; the call still running says what it's doing; and the turn's summary counts the
// command that stayed failed (npm test) and the step (the api's start), not the lint a retry fixed.
{
  const turn = wordsBlocks("words-turn")
  const messages = entriesToMessages(turn, { kind: "live", running: true, provider: "cursor" }).messages
  const calls = messages.flatMap((message) => pairTools(message.blocks))
  assert.equal(calls.length, turn.filter((block) => block.type === "tool").length, "every call of the turn is a row")
  // The row's whole line, as a reader reads it: its words, then what is still true at its end (a failure, its exit).
  const said = calls.map((call) =>
    (
      renderToStaticMarkup(
        <TranscriptSourceContext value={{ threadPath: "/fixture/thread" }}>
          <HarnessContext value="cursor">
            <TurnRunningContext value>
              <ToolRow call={call} />
            </TurnRunningContext>
          </HarnessContext>
        </TranscriptSourceContext>
      )
    ).replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim()
  )
  for (const expected of ["Started fin:own-words on Codex", "Answered fin:own-words: Squash it", "Messaged apex:Release notes", "Opened PR #374", "Start the app (api) failed", "Showed rows-after.png", "npm test failed · exit 2", "tool-row.tsx …/src/components/transcript :120–180", "+3 −2", "Edit 3 files +4 −2", "Starting fin:verify on"])
    assert.ok(said.some((row) => row.includes(expected)), `no row says "${expected}": ${JSON.stringify(said)}`)
  assert.deepEqual(said.filter((row) => /\bmako$/.test(row)), [], "no Mako tool's row names its server")
  // Failed and still failed: npm test and the app's api start. The lint a retry fixed isn't among them.
  const work = summarizeToolWork(calls, "cursor")
  assert.deepEqual([work.failed, work.failedCommands], [2, 1], "the command that stayed failed and the failed step count; the lint a retry fixed doesn't")
  assert.equal(workHeadline(work).failed, "a command and another step failed", "and the summary's line says so first")
}
console.log("Tool row words: the fixture's Mako tools and row facts each say what happened, none names the mako server, and the summary counts what stayed failed")

// A computer call the person paused or stopped reads as their decision, in calm colours, for every harness: no red,
// no "failed", its own words at the row's end. A computer call that broke still reads as failed.
{
  const js = HARNESS_TOOL_SAMPLES.filter((sample) => sample.source.name && sample.expect.kind === "computer")
  assert.ok(js.length > 1, "the samples hold the computer tool for more than one harness")
  for (const [index, sample] of js.entries())
    for (const [held, output] of [
      ["paused", programErrorText(driveRefusal({ state: "paused", input: "scroll" }))],
      ["stopped", programErrorText(driveRefusal({ state: "stopped" }))],
      [undefined, "Error native-driver-error (outcome unknown): The driver stopped answering."],
    ] as const) {
      const entry: Entry = { type: "tool", id: `held-${index}`, name: sample.source.name!, input: sample.source.input, output, status: "failed" }
      const call = pairTools(entriesToMessages([entry], { kind: "live", running: false, provider: sample.source.harness }).messages[0]!.blocks)[0]!
      const markup = renderToStaticMarkup(
        <TranscriptSourceContext value={{ threadPath: "/fixture/thread" }}>
          <HarnessContext value={sample.source.harness}>
            <ToolRow call={call} />
          </HarnessContext>
        </TranscriptSourceContext>
      )
      const label = `${sample.source.harness} ${held ?? "broken"}`
      if (held) {
        assert.match(markup, new RegExp(`data-person-hold="${held}"[^>]*>${held} by you<`), `${label}: the row says who held it`)
        assert.doesNotMatch(markup, /text-negative|>failed</, `${label}: no red and no "failed"`)
      } else assert.match(markup, /text-negative[^>]*>failed</, `${label}: a broken call still reads as failed`)
    }
}
console.log("Tool row words: a computer call the person paused or stopped says so in calm colours for every harness; one that broke still fails")

// Console (Settings › Appearance › Chat style) draws the same row with two facts more: how the call stands, for its
// gutter glyph, and how long it took, at the end of its leader. Reader draws neither. An output is one row per line,
// for the tree it hangs from; an input is name and value lines, never JSON.
{
  const entry: Entry = { type: "tool", id: "timed", name: "Bash", input: JSON.stringify({ command: "npm test" }), output: "ok", status: "completed" }
  const settled = pairTools(entriesToMessages([entry], { kind: "live", running: false, provider: "claude" }).messages[0]!.blocks)[0]!
  const timed = { ...settled, startedAt: 1_000, endedAt: 7_400 }
  const row = (style: "reader" | "console", call: typeof settled = timed) =>
    renderToStaticMarkup(
      <TranscriptSourceContext value={{ threadPath: "/fixture/thread" }}>
        <ChatStyleContext value={style}>
          <ToolRow call={call} />
        </ChatStyleContext>
      </TranscriptSourceContext>
    )
  assert.match(row("console"), /data-tool-took[^>]*>6s</, "Console says how long the call took")
  assert.doesNotMatch(row("reader"), /data-tool-took/, "Reader doesn't")
  assert.match(row("console"), /data-tool-state="done"/, "a call that ended well stands done")
  assert.match(row("console", { ...timed, isError: true }), /data-tool-state="failed"/, "one that broke stands failed")
  const running = { ...settled, startedAt: 1_000, pending: true }
  assert.match(row("console", running), /data-tool-state="running"/, "one still going stands running")
  assert.doesNotMatch(row("console", running), /data-tool-took/, "and has no time yet")

  const output = (style: "reader" | "console") =>
    renderToStaticMarkup(<ChatStyleContext value={style}><Output text={"PASS a.test.ts\n\nTests: 3 passed\n"} /></ChatStyleContext>)
  assert.equal(output("console").match(/data-tree-row/g)?.length, 3, "an output's lines are rows, a blank one kept, the last newline not")
  assert.doesNotMatch(output("reader"), /data-tree-row/, "Reader's output is one block of text")
  assert.deepEqual(
    toolArgumentLines(JSON.stringify({ title: "Retry the sync", labels: ["sync", "server"], count: 2 })),
    [["title", "Retry the sync"], ["labels", '["sync","server"]'], ["count", "2"]],
    "an input is its names and values, a string as itself"
  )
}
console.log("Tool row words: Console adds a call's state and its time, draws an output as rows and an input as name and value lines; Reader adds none")

// A failed call in Console reads as Tern's does: its output in the text's own colour inside a red frame (the
// stylesheet's), and at its foot "✗ Failed", the exit code when there is one, and how long it ran. Reader keeps its
// output red. A fold's strip shows a glyph once however many kinds draw it.
{
  const entry: Entry = { type: "tool", id: "broke", name: "Bash", input: JSON.stringify({ command: "npm test" }), output: "FAIL a.test.ts", status: "failed" }
  const call = { ...pairTools(entriesToMessages([entry], { kind: "live", running: false, provider: "claude" }).messages[0]!.blocks)[0]!, startedAt: 1_000, endedAt: 8_000 }
  const output = (style: "reader" | "console") =>
    renderToStaticMarkup(<ChatStyleContext value={style}><Output text="FAIL a.test.ts" isError /></ChatStyleContext>)
  assert.match(output("console"), /text-foreground/, "Console's failed output is in the text's colour")
  assert.doesNotMatch(output("console"), /text-negative/, "and not red")
  assert.match(output("reader"), /text-negative/, "Reader's stays red")
  const foot = renderToStaticMarkup(<HarnessContext value="claude"><FailedFoot call={call} /></HarnessContext>)
  assert.match(foot, /data-tool-failed/, "the foot is marked for the frame")
  assert.match(foot.replace(/<[^>]+>/g, ""), /^✗ Failed.* · 7s$/, `the foot says it failed and how long it ran: ${foot}`)
  const strip = (kinds: Parameters<typeof ToolKindStrip>[0]["kinds"]) => renderToStaticMarkup(<ToolKindStrip kinds={kinds} />).match(/<svg/g)?.length
  assert.equal(strip(["search", "find", "read", "search"]), 2, "a grep and a glob draw one glyph, a read another")
  assert.equal(strip(["read", "edit", "shell", "search", "todo", "think", "web-fetch", "agent"]), 7, "past seven glyphs an ellipsis")
}
console.log("Tool row words: Console frames a failed call's output in the text's colour with a \"✗ Failed · 7s\" foot; Reader keeps it red")
