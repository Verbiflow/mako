import assert from "node:assert/strict"
import { createMakoBridge } from "@mako/host/contracts/renderer-bridge"
import type { TerminalCreateOptions, TerminalEvent, TerminalSession, TerminalSnapshot } from "@mako/host/contracts/terminal"
import { MAX_RUN_CHARACTERS, shellCommand, shellInput } from "../src/lib/shell-blocks.ts"
import { terminalStore } from "../src/state/terminal.ts"
import { idleTerminalForWorkspace, runInTerminal } from "../src/state/terminal-run.ts"
import { shellPlace } from "../src/state/shell-place.ts"
import type { AcpConversation } from "../src/state/acp-state.ts"

/**
 * Run on a transcript's shell blocks: which blocks get it and what each types (`shellCommand`, `shellInput`), where a
 * Thread's shells run (`shellPlace`), and which shell takes the command (`terminalActions.run`): an idle one of the
 * Thread's folder on the right computer, or a new one there, never one running a program, never another folder's or
 * another computer's, and nothing at all when no shell starts there.
 */

// Which blocks qualify, and what each runs.
const runs: Array<[source: string, language: string | null, command: string | undefined, why: string]> = [
  ["npm test\n", "bash", "npm test", "a shell block runs as written"],
  ["npm test\n", "sh", "npm test", "sh"],
  ["npm test\n", "zsh", "npm test", "zsh"],
  ["npm test\n", "shell", "npm test", "shell"],
  ["npm test\n", "Bash", "npm test", "a language's case is the fence's own"],
  ["npm ci\nnpm run build\n", "bash", "npm ci\nnpm run build", "a multi-line block runs whole, as written"],
  ["cat > notes.txt <<'EOF'\nfirst\n  second\nEOF\n", "bash", "cat > notes.txt <<'EOF'\nfirst\n  second\nEOF", "a heredoc runs as written"],
  ["\n\nnpm test\n\n", "bash", "npm test", "blank lines around it are left out"],
  ["npm ci\r\nnpm test\r\n", "bash", "npm ci\nnpm test", "Windows line ends read as lines"],
  ["$ npm test\n", "console", "npm test", "a console block's prompt is stripped"],
  ["$ npm test\n\n> mako@0.1.0 test\n> node test.js\n\n5 passing\n$ git status\nOn branch main\n", "console", "npm test\ngit status", "its output is left out, even output that looks like a continuation"],
  ["$ npm ci\n$ npm test\n", "bash", "npm ci\nnpm test", "a shell block written as a session is read as one"],
  ["  $ ls -la\ntotal 0\n", "shellsession", "ls -la", "a session's prompt may be indented"],
  ["$ ls\nREADME.md\n", null, "ls", "an unnamed block with prompts is a session"],
  ["$ ls\nREADME.md\n", "shell-session", "ls", "shell-session"],
  ["$ docker run \\\n>   --rm alpine \\\n    echo hi\nhi\n", "console", "docker run \\\n  --rm alpine \\\n    echo hi", "a line ending in `\\` takes the next, with or without the `>` prompt"],
  ["$ echo 'one\n> two'\none\ntwo\n", "console", "echo 'one\ntwo'", "an open quote takes the next line"],
  ["$ echo \"it's\" # it's fine\nit's\n", "console", "echo \"it's\" # it's fine", "a quote in a comment or inside the other quote opens nothing"],
  ["$ cat <<EOF > out.txt\nhello\n$ not a prompt\nEOF\n$ wc -l out.txt\n2 out.txt\n", "console", "cat <<EOF > out.txt\nhello\n$ not a prompt\nEOF\nwc -l out.txt", "a heredoc's body goes with its command, even a line like a prompt"],
  ["$ cat <<-END\n\tindented\n\tEND\ndone\n", "console", "cat <<-END\n\tindented\n\tEND", "a `<<-` heredoc ends at its word after tabs"],
  ["$ grep x <<< \"$value\"\nx\n", "console", "grep x <<< \"$value\"", "a here-string is no heredoc"],
  ["$ echo $((1 << 2))\n4\n", "console", "echo $((1 << 2))", "nor is a shift"],
  ["$ npm test |\n> tee log.txt\n", "console", "npm test |\ntee log.txt", "a line ending in a pipe takes the next"],
  ["const x = 1\n", "ts", undefined, "not a shell's language"],
  ["npm test\n", "text", undefined, "text isn't a shell"],
  ["npm test\n", null, undefined, "an unnamed block without prompts could be anything"],
  ["npm test\n", "console", undefined, "a console block without prompts is output"],
  ["Tests: 5 passed\n", "shellsession", undefined, "a session without prompts is output"],
  ["", "bash", undefined, "an empty block"],
  ["\n  \n", "bash", undefined, "a blank block"],
  ["# just a note\n\n", "bash", "# just a note", "a comment is a command the shell ignores"],
  ["npm test \\\n", "bash", undefined, "a last line ending in `\\` leaves the shell waiting"],
  ["$ cat <<EOF\nnever ends\n", "console", undefined, "nor does a heredoc that never ends"],
  ["echo \u202eevil\n", "bash", undefined, "a bidi override would show other than it types"],
  ["echo zero\u200bwidth\n", "bash", undefined, "a zero-width space would too"],
  ["\ufeffecho bom\n", "bash", undefined, "a byte-order mark would too"],
  ["echo \u001b[31mred\n", "bash", undefined, "an escape would drive the terminal"],
  ["echo one\recho two\n", "bash", undefined, "a lone carriage return would hide the line before it"],
  ["echo a\u2028b\n", "bash", undefined, "a line separator draws as a line the shell doesn't see"],
  ["printf 'a\tb'\n", "bash", "printf 'a\tb'", "a tab is fine"],
  [`echo ${"x".repeat(MAX_RUN_CHARACTERS)}\n`, "bash", undefined, "past the longest Run types"],
]
for (const [source, language, command, why] of runs) assert.equal(shellCommand(source, language), command, why)

// What each types: one line entered; several pasted whole where the shell takes pastes, else line by line.
assert.equal(shellInput("npm test", true), "npm test\r")
assert.equal(shellInput("npm test", false), "npm test\r")
assert.equal(shellInput("npm ci\nnpm test", true), "\x1b[200~npm ci\nnpm test\x1b[201~\r")
assert.equal(shellInput("npm ci\nnpm test", false), "npm ci\rnpm test\r")
console.log("shell blocks: languages, prompts, output, continuations, heredocs and hidden characters passed")

// Where a Thread's shells run.
// SAFETY: `shellPlace` reads only a conversation's key, folder, place and copy, which each case sets.
const conversation = (fields: Partial<AcpConversation>) => ({ key: "c1", cwd: "/work/shop", ...fields }) as AcpConversation
assert.deepEqual(shellPlace(conversation({})), { cwd: "/work/shop" }, "a Thread on this Mac runs in its folder here")
assert.deepEqual(shellPlace(conversation({ elsewhere: "a cloud machine" })), { cwd: "/work/shop", conversation: "c1" }, "a cloud Thread's run on its machine")
assert.equal(shellPlace(conversation({ elsewhere: "Studio Mac", elsewhereKind: "desktop" })), undefined, "a Thread on another device gets no Run")
assert.equal(shellPlace(conversation({ copy: { at: 1 } })), undefined, "nor one read from its copy while its device is off")
assert.equal(shellPlace(conversation({ cwd: "" })), undefined, "nor one with no folder")
assert.equal(shellPlace(undefined), undefined)

// Which shell takes it.
const shell = (id: string, fields: Partial<TerminalSession> = {}): TerminalSession => ({
  id, title: id, cwd: "/work/shop", createdAt: 0, updatedAt: 0, status: "running", cols: 80, rows: 24, sequence: 0, ...fields,
})
assert.equal(idleTerminalForWorkspace([shell("a"), shell("b")], "b", "/work/shop")?.id, "b", "the one on screen first")
assert.equal(idleTerminalForWorkspace([shell("a"), shell("b", { foreground: "npm" })], "b", "/work/shop")?.id, "a", "never one running a program")
assert.equal(idleTerminalForWorkspace([shell("a", { status: "exited" })], "a", "/work/shop"), undefined, "nor one that ended")
assert.equal(idleTerminalForWorkspace([shell("a", { cwd: "/work/other" })], "a", "/work/shop"), undefined, "nor another folder's")
assert.equal(idleTerminalForWorkspace([shell("a")], "a", "/work/shop", "c1"), undefined, "nor this Mac's for a cloud Thread")
assert.equal(idleTerminalForWorkspace([shell("a", { conversation: "c1" })], "a", "/work/shop"), undefined, "nor its machine's for a Thread here")

let sessions: TerminalSession[] = []
let writes: Array<{ id: string; data: string }> = []
let created: Array<{ cwd: string; conversation?: string }> = []
/** What a new shell prints first, what it prints 100 ms later, and whether it ends at once (its folder is gone). */
type NewShell = { data: string; later?: string; exits?: boolean }
let fresh: NewShell = { data: "$ " }
let refuse: string | undefined
/** Every shell opened, across the cases: each new one's ID is its own, as the daemon's are. */
let opened = 0
let listener: ((event: TerminalEvent) => void) | undefined
/** Replies reach the bridge decoded from JSON, as the web transport's do, typed only by the bridge method that asked. */
const overWire = (reply: TerminalSession | TerminalSession[] | TerminalSnapshot) => JSON.parse(JSON.stringify(reply))
const bridge = createMakoBridge({
  invoke: async (channel, ...args) => {
    if (channel === "mako:terminal-list") return overWire(sessions)
    if (channel === "mako:terminal-create") {
      // SAFETY: `terminalCreate` sends its `TerminalCreateOptions` as the call's one argument.
      const options = args[0] as TerminalCreateOptions
      if (refuse) throw new Error(refuse)
      created.push({ cwd: options.cwd, ...(options.conversation && { conversation: options.conversation }) })
      const session = shell(`new-${++opened}`, { cwd: options.cwd, createdAt: 100 + opened, ...(options.conversation && { conversation: options.conversation }) })
      sessions = [session, ...sessions]
      if (fresh.exits)
        setTimeout(() => {
          const ended: TerminalSession = { ...session, status: "exited", exitCode: 1 }
          sessions = sessions.map((each) => (each.id === ended.id ? ended : each))
          listener?.({ type: "status", session: ended })
        }, 10)
      return overWire(session)
    }
    if (channel === "mako:terminal-attach") {
      const session = sessions.find((each) => each.id === args[0])
      if (!session) throw new Error("no such shell")
      const snapshot: TerminalSnapshot = { session, sequence: 0, data: session.id.startsWith("new-") ? fresh.data : "$ \x1b[?2004h" }
      const later = session.id.startsWith("new-") ? fresh.later : undefined
      if (later) setTimeout(() => listener?.({ type: "output", sessionId: session.id, sequence: 1, data: later }), 100)
      return overWire(snapshot)
    }
    if (channel === "mako:terminal-write") {
      writes.push({ id: String(args[0]), data: String(args[1]) })
      return undefined
    }
    return undefined
  },
  onEvent: () => () => undefined,
  onTerminalEvent: (next) => {
    listener = next
    queueMicrotask(() => next({ type: "connection", state: "ready" }))
    return () => {
      listener = undefined
    }
  },
  pathForFile: () => null,
  resolveFileUrl: (url) => url,
})
Object.assign(globalThis, { window: { mako: bridge } })

async function run(setup: { sessions: TerminalSession[]; active?: string }, target: { cwd: string; conversation?: string; command: string }) {
  sessions = setup.sessions
  writes = []
  created = []
  terminalStore.set({ activeId: setup.active, unplaced: {}, fault: undefined })
  const typed = await runInTerminal(target)
  return { typed, writes, created, active: terminalStore.get().activeId }
}

const local = { cwd: "/work/shop", command: "npm test" }

let result = await run({ sessions: [shell("a"), shell("b")], active: "b" }, local)
assert.deepEqual(result.writes, [{ id: "b", data: "npm test\r" }], "the idle shell on screen takes it")
assert.deepEqual(result.created, [], "and none is opened")

result = await run({ sessions: [shell("a"), shell("b", { foreground: "vim" })], active: "b" }, local)
assert.deepEqual(result.writes, [{ id: "a", data: "npm test\r" }], "a shell running a program is passed over for an idle one")
assert.equal(result.active, "a", "which is shown")

result = await run({ sessions: [shell("b", { foreground: "npm" })], active: "b" }, local)
assert.deepEqual(result.created, [{ cwd: "/work/shop" }], "with no idle shell, one is opened in the Thread's folder")
assert.deepEqual(result.writes, [{ id: `new-${opened}`, data: "npm test\r" }], "and the command typed there, once it's at its prompt")
assert.equal(result.active, `new-${opened}`)

result = await run({ sessions: [shell("o", { cwd: "/work/other" })], active: "o" }, local)
assert.deepEqual(result.created, [{ cwd: "/work/shop" }], "another folder's shell is never used")
assert.equal(result.writes[0]?.id, `new-${opened}`)

result = await run({ sessions: [shell("here")], active: "here" }, { ...local, conversation: "c1" })
assert.deepEqual(result.created, [{ cwd: "/work/shop", conversation: "c1" }], "a cloud Thread's command goes to a shell on its machine")
assert.deepEqual(result.writes, [{ id: `new-${opened}`, data: "npm test\r" }], "never into this Mac's shell at the same path")

result = await run({ sessions: [shell("m", { conversation: "c1" })], active: undefined }, { ...local, conversation: "c1" })
assert.deepEqual(result.writes, [{ id: "m", data: "npm test\r" }], "its machine's idle shell takes it")

// Several lines go as one paste to a shell that takes pastes whole, else line by line.
result = await run({ sessions: [shell("a")], active: "a" }, { ...local, command: "npm ci\nnpm test" })
assert.deepEqual(result.writes, [{ id: "a", data: "\x1b[200~npm ci\nnpm test\x1b[201~\r" }], "pasted whole at a zsh or bash prompt")
fresh = { data: "sh-3.2$ " }
result = await run({ sessions: [], active: undefined }, { ...local, command: "npm ci\nnpm test" })
assert.deepEqual(result.writes, [{ id: `new-${opened}`, data: "npm ci\rnpm test\r" }], "entered line by line where the shell can't take a paste")
fresh = { data: "Last login: today\r\n", later: "% \x1b[?2004h" }
result = await run({ sessions: [], active: undefined }, { ...local, command: "npm ci\nnpm test" })
assert.deepEqual(result.writes, [{ id: `new-${opened}`, data: "\x1b[200~npm ci\nnpm test\x1b[201~\r" }], "a new shell's prompt is waited for, which says it takes pastes")
fresh = { data: "$ " }

// Nothing is typed where no shell starts.
fresh = { data: "", exits: true }
result = await run({ sessions: [], active: undefined }, local)
assert.equal(result.typed, false, "a shell that ends at once (its folder is gone) gets nothing")
assert.deepEqual(result.writes, [])
fresh = { data: "$ " }
refuse = "This Thread's cloud machine runs an older Mako, which can't open a shell there yet."
result = await run({ sessions: [shell("here")], active: "here" }, { ...local, conversation: "c1" })
assert.equal(result.typed, false, "a machine that can't open a shell gets nothing")
assert.deepEqual(result.writes, [], "and no shell of this Mac's takes it instead")
refuse = undefined
console.log("shell run: an idle shell of the Thread's folder on its computer, or a new one there, never a busy one passed")
