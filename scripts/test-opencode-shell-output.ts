// A running command's output as it runs, on OpenCode (`OpenCodeShellOutput`): OpenCode 2.x writes a shell call's output
// to the shell's own file and says nothing of it until the call returns. Its events are shaped as opencode 2.4.3 sent
// them in the `stopped-shell` decode pair; the file is written here as the command would.
import assert from "node:assert/strict"
import { appendFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { OpenCodeEvent } from "@opencode/client"
import type { LiveUpdate } from "@mako/sessions/live-content"
import { OpenCodeShellOutput, SHELL_OUTPUT_LIMIT } from "@mako/host/harnesses/opencode/shell-output"
import { testScratch } from "./lib/test-scratch.mjs"

const ROOT = "ses_root"
const home = testScratch("mako-opencode-shell-output-")
const emitted: LiveUpdate[] = []
// An hour between reads: the test reads itself.
const output = new OpenCodeShellOutput(() => ROOT, (updates) => emitted.push(...updates), 3_600_000)

// SAFETY: shaped as opencode 2.4.3's events in the `stopped-shell` pair, with only the fields this reads.
const event = (value: { type: OpenCodeEvent["type"]; data: unknown }) => value as OpenCodeEvent
const created = (id: string, session: string, call: string, file: string, status = "running") => event({
  type: "shell.created",
  data: { info: { id, status, command: "tail -f notes.md", cwd: home, shell: "/bin/zsh", file, metadata: { sessionID: session, callID: call }, time: { started: 1 } } },
})
const appended = () => emitted.splice(0).map((update) => update.kind === "tool-update" ? [update.id, update.outputAppend] : [update.kind])

const file = join(home, "sh_1.out")
writeFileSync(file, "")
output.observe(created("sh_1", ROOT, "call_1", file))
await output.read()
assert.deepEqual(appended(), [], "an empty file streams nothing")
appendFileSync(file, "The release ships on Friday.\n")
await output.read()
assert.deepEqual(appended(), [["ses_root:call_1", "The release ships on Friday.\n"]], "what the file grew by goes to the call's row")
// A character split across two reads arrives whole.
const word = Buffer.from("café\n")
appendFileSync(file, word.subarray(0, 4))
await output.read()
appendFileSync(file, word.subarray(4))
await output.read()
assert.equal(appended().map(([, text]) => text).join(""), "café\n", "a character split between reads arrives once, whole")

// A subagent's call isn't the conversation's row, and a shell that isn't running streams nothing.
output.observe(created("sh_2", "ses_child", "call_2", file))
output.observe(created("sh_3", ROOT, "call_3", file, "exited"))
appendFileSync(file, "QA signs off on Thursday.\n")
await output.read()
assert.deepEqual(appended(), [["ses_root:call_1", "QA signs off on Thursday.\n"]], "only the root session's running calls stream")

// The call's end carries the whole output: nothing more streams for it, even while its shell runs on in the background.
output.observe(event({ type: "session.tool.failed", data: { sessionID: ROOT, id: "call_1", metadata: { shellID: "sh_1" } } }))
appendFileSync(file, "after the call\n")
await output.read()
assert.deepEqual(appended(), [], "a call's end stops its stream")

// A shell that exits stops too, and a call streams no more than the limit; its result carries the rest.
const big = join(home, "sh_4.out")
writeFileSync(big, "x".repeat(SHELL_OUTPUT_LIMIT + 10))
output.observe(created("sh_4", ROOT, "call_4", big))
for (let read = 0; read < 8; read++) await output.read()
assert.equal(appended().map(([, text]) => text).join("").length, SHELL_OUTPUT_LIMIT, "a call streams up to the limit")
output.observe(event({ type: "shell.exited", data: { id: "sh_4", status: "exited", exit: 0 } }))
appendFileSync(big, "more")
await output.read()
assert.deepEqual(appended(), [], "an exited shell streams nothing more")
output.close()
console.log("PASS: a running OpenCode command's output streams into its call's row from its shell's file, whole characters, up to the limit, until the call or the shell ends")
