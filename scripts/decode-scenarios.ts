import { dirname, join } from "node:path"
import { crc32, deflateSync } from "node:zlib"
import type { JsonObject } from "@mako/host/contracts/json"
import type { Bill, ScriptedReply } from "./scripted-model.ts"

/**
 * The turns `harness-decode-pairs.ts` records against every harness. A pair
 * kept under `fixtures/native-decoding/<harness>/pairs/<name>/` was recorded
 * from the scenario of that name.
 */
/** A function tool takes `arguments`; a freeform one (Codex's `apply_patch`) takes `input` text. */
export type Call = { name: string } & ({ arguments: JsonObject } | { input: string })

export type Todo = { id: string; content: string; status: "pending" | "in_progress" | "completed" }

/** A tool some harnesses lack: absent, with why, for one that has none as Mako launches it. */
export type Optional<Tool> = Tool | { absent: string }

/** A harness's own tools, as its model calls them. */
export interface ToolVocabulary {
  /** A read of `path`, or of `lines.limit` lines from line `lines.offset` (1-based). */
  read(path: string, lines?: LineRange): Call
  shell(command: string, description: string): Call
  edit(path: string, from: string, to: string): Call
  /** A look at an image file, whose result the model sees as the image. */
  viewImage(path: string): Call
  todos: Optional<(items: Todo[]) => Call>
  /** A search of the project's files for `pattern`, through the harness's own tool rather than the shell. */
  search: Optional<(pattern: string) => Call>
  /** A JavaScript cell that calls the harness's tools itself, and the model whose turns have one. */
  codeMode: Optional<CodeMode>
  /** A question for the person, with options; every recorder answers with the first. */
  ask: Optional<(question: Question) => Call>
  /** How a plan-mode turn proposes `plan`: the steps that end it, approved where the harness asks. */
  plan: Optional<(plan: string) => Step[]>
  /** A subagent started on a task, which runs its own calls and reports back. */
  subagent: Optional<SubagentTools>
  /** A watch left running on `command`, each line it prints reported to the agent as it comes. */
  monitor: Optional<(command: string, description: string) => Call>
  /**
   * How the model cites line `line` of `path` in its answer, for a harness
   * whose client links a markup of its own (Devin's `<ref_snippet>`); any
   * other's model names the file.
   */
  cite?: (path: string, line: number) => string
}

/** What a subagent is started on: the harness's own subagent tool takes both, and runs it apart from the turn when `background`. */
export type Task = { description: string; prompt: string; background?: true }

export interface SubagentTools {
  /** The call that starts a subagent on `task`, which returns its report unless it runs in the background or the harness has `wait`. */
  start(task: Task): Call
  /** The call that waits for the report of one not in the background, for a harness whose start returns at once (Codex's `wait_agent`). */
  wait?: Call
  /** The model whose turns offer these tools, for a harness that offers them to some models only. */
  model?: string
  /**
   * Every subagent runs apart from the turn that starts it, and its report
   * wakes the harness for a turn of its own (OpenCode 2.3.0, whose
   * `subagent` takes no `background`). A task meant to be waited for is
   * started so: the turn says it started, and the answer that followed the
   * report is the woken turn's.
   */
  always?: "background"
}

/** A type, not an interface, so it is JSON a call's arguments can carry. */
export type Question = {
  header: string
  question: string
  options: { label: string; description: string }[]
}

export interface CodeMode {
  model: string
  cell(source: string): Call
}

export interface LineRange {
  offset: number
  limit: number
}

export interface Turn {
  prompt: string
  steps: Step[]
  /** Stopped a second after its first tool starts, as a person pressing Stop while it runs. */
  stop?: true
  /** Run in the harness's plan mode; the turn after one without it runs in the session's own mode again. */
  plan?: true
  /** A manual compaction instead of a prompt, as Mako starts one; `prompt` is what a person types for it. */
  compact?: true
  /** Steered into the turn a second after its first tool starts, as a person sending a message while it runs. */
  steer?: string
  /**
   * A rewind instead of a prompt, to before the turn of this index (0-based,
   * counting only prompted turns), as a person rewinding in the harness's own
   * client. Mako draws nothing for it; `prompt` is what a person types for it.
   */
  rewind?: number
  /**
   * The harness's process closed and a new one resumed the session, as Mako
   * does when an idle conversation's process has closed, instead of a prompt.
   * What the harness sends while it opens is history; `prompt` is only a label.
   */
  resume?: true
  /** Files of the scenario's `images` or `attached` sent with the prompt, staged as Mako stages an attachment. */
  attachments?: string[]
}

/** How long a turn's first tool runs before it is stopped or steered. */
export const STOP_AFTER_MS = 1000

export interface Step {
  reasoning?: string
  text?: string
  /** The call, given the request the model is answering, whose instructions can name a path the call needs. */
  call?: (tools: ToolVocabulary, project: string, heard: string) => Call
  fail?: ScriptedReply["fail"]
  /** The harness's own steps for proposing this plan (`ToolVocabulary.plan`). */
  plan?: string
  /** Text the request this step answers must carry: a steered message the harness had to deliver. */
  hears?: string
  /** What else that request must carry, given it and the folder the turn's attachments were staged in: says what it lacks. */
  carries?: (heard: string, staged: string) => string | undefined
  /** An answer citing a file's line, written as the harness's model cites one (`ToolVocabulary.cite`), in place of `text`. */
  cites?: (tools: ToolVocabulary, project: string) => string
  /**
   * A subagent started on the task, whose own requests take `steps`: the
   * scripted model tells them from its parent's by the task's prompt, which
   * they carry and the parent's carry only beside the turn's own prompt.
   */
  subagent?: Task & { steps: Step[] }
}

/**
 * Turns a person could ask for, each answered by a scripted model step by
 * step. The prompts name what to do, so a harness's own model, which only
 * the prompt steers, takes the same path.
 */
export type Need = "todos" | "search" | "codeMode" | "ask" | "plan" | "subagent" | "monitor"

/**
 * What a scenario does to a running session besides prompting it, which each
 * recorder drives or says why it can't. `still-running` drives the session as
 * another client of the harness does and keeps that client's record of it as
 * it stands while the session is still open there.
 */
export type Control = "steer" | "rewind" | "compact" | "resume" | "still-running"

export interface Scenario {
  name: string
  about: string
  /**
   * The model's answer, once, if the harness asks for one after the last
   * step on a report that came in: in a turn of its own once that turn had
   * ended (Grok 1.0.70 wakes on its watch's end), or in the turn it holds open
   * for its background subagent (Devin 3000.11.205). A harness that only takes
   * the report into the turn's next request asks for none.
   */
  woken?: Step
  files: Record<string, string>
  /** Image files, written beside `files`. */
  images?: Record<string, Buffer>
  /**
   * Files a prompt attaches, kept outside the project as Mako keeps a prompt's attachments (`stagedFolder`): the agent
   * reaches them only through what its harness sends it.
   */
  attached?: Record<string, string | Buffer>
  turns: Turn[]
  /** The optional tools its steps call; a harness without one skips the scenario. */
  needs?: Need[]
  controls?: Control[]
  /** Set on the harness, as a harness's own knob for this scenario. */
  env?: Record<string, string>
  /** Why the harness asks the person nothing in it: a recording that shows a permission request fails. */
  unasked?: string
  /** Why its steps need the scripted model, for a scenario a harness's own model can't be steered through. */
  scripted?: string
  /** Why only a real session Mako's live driver ran records it, kept with `--capture` (`scripts/probe-provider-turn.mjs`). */
  captured?: string
  /** What the server bills each scripted reply, which only a recorder whose stand-in reports a bill (`Recorder.bills`) records. */
  bill?: Bill
}

function todos(tools: ToolVocabulary, items: Todo[]): Call {
  if ("absent" in tools.todos) throw new Error(tools.todos.absent)
  return tools.todos(items)
}

function search(tools: ToolVocabulary, pattern: string): Call {
  if ("absent" in tools.search) throw new Error(tools.search.absent)
  return tools.search(pattern)
}

function cell(tools: ToolVocabulary, source: string): Call {
  if ("absent" in tools.codeMode) throw new Error(tools.codeMode.absent)
  return tools.codeMode.cell(source)
}

function monitor(tools: ToolVocabulary, command: string, description: string): Call {
  if ("absent" in tools.monitor) throw new Error(tools.monitor.absent)
  return tools.monitor(command, description)
}

function ask(tools: ToolVocabulary, question: Question): Call {
  if ("absent" in tools.ask) throw new Error(tools.ask.absent)
  return tools.ask(question)
}

const RELEASE_DAY: Question = {
  header: "Release day",
  question: "Which day should the release ship?",
  options: [
    { label: "Friday", description: "Keep the day notes.md names." },
    { label: "Monday", description: "Move it past the weekend." },
  ],
}

/**
 * The plan file a plan-mode turn's instructions name, which the harness reads
 * its proposed plan from: the model writes the plan there, then calls the
 * tool that proposes it with no plan of its own.
 */
export function planFile(harness: string, heard: string): string {
  // Grok 1.0.46: "Write your plan to <path>"; Claude Code 2.1.283: a file under its `plans` folder.
  const named = /Write your plan to (\/[^\s"'`\\]+?\.md)|(\/[^\s"'`\\]+\/plans\/[^\s"'`\\]+\.md)/.exec(heard)
  const path = named?.[1] ?? named?.[2]
  if (!path) throw new Error(`${harness}'s plan-mode request names no plan file: ${[...heard.matchAll(/.{0,160}plan file.{0,200}/gi)].map((match) => match[0]).slice(0, 3).join(" | ") || heard.slice(0, 400)}`)
  return path
}

const RELEASE_PLAN = "1. Change Friday to Monday in notes.md.\n2. Tell QA the new day."

const NOTES = "The release ships on Friday.\nQA signs off on Thursday.\n"

/** 3,000 numbered lines: past the 2,000 most harnesses read at once, and short enough to keep. */
/**
 * The summary the harness asks its model for, in the shape each checks: a
 * single `<summary>` block of at least 500 characters (Grok 1.0.46's
 * `MIN_SUMMARY_SEED_CHARS`) under OpenCode 2.0.1's template headings. Each
 * asks again when its summary lacks its shape.
 */
export const COMPACT_SUMMARY = [
  "<summary>",
  "## Objective", "- Find out which day the release ships, as notes.md states it.",
  "## Requirements", "- Don't run commands; read notes.md only.",
  "## Decisions", "- Answer from notes.md alone, without changing it.",
  "## Work State",
  "### Completed", "- Read notes.md: \"The release ships on Friday.\" and \"QA signs off on Thursday.\"", "- Told the person the release ships on Friday.",
  "### Active", "- (none)",
  "### Blocked", "- (none)",
  "## Next Move", "1. Answer follow-up questions about the release day from this summary.",
  "## Relevant Files", "- `notes.md`: names the release day (Friday) and the QA sign-off day (Thursday).",
  "## Important Context", "- notes.md has two lines and nothing else; no file was changed.",
  "</summary>",
].join("\n")

const LONG_LOG = Array.from({ length: 3000 }, (_, index) => `entry ${index + 1}`).join("\n") + "\n"

/** A `size`-square PNG of one colour: small enough to keep in a pair, and an image every model reads. */
function solidPng(size: number, [red, green, blue]: [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data])
    const framing = Buffer.alloc(8)
    framing.writeUInt32BE(data.length, 0)
    framing.writeUInt32BE(crc32(body), 4)
    return Buffer.concat([framing.subarray(0, 4), body, framing.subarray(4)])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header[8] = 8 // bits per channel
  header[9] = 2 // truecolour
  const row = Buffer.from([0, ...Array.from({ length: size }, () => [red, green, blue]).flat()])
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: size }, () => row)))),
    chunk("IEND", Buffer.alloc(0)),
  ])
}

/**
 * A one-page PDF whose page shows `text`, its page's content compressed as a PDF writer compresses it (so the words
 * aren't in its bytes as written) and its cross-reference table at the offsets it names, as any reader opens one.
 */
function textPdf(text: string): Buffer {
  const content = deflateSync(Buffer.from(`BT /F1 18 Tf 72 720 Td (${text}) Tj ET`, "latin1"))
  const words = (text: string) => Buffer.from(text, "latin1")
  const objects = [
    words("<< /Type /Catalog /Pages 2 0 R >>"),
    words("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
    words("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>"),
    Buffer.concat([words(`<< /Length ${content.length} /Filter /FlateDecode >>\nstream\n`), content, words("\nendstream")]),
    words("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"),
  ]
  const parts: Buffer[] = [words("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")]
  let length = parts[0]!.length
  const add = (bytes: Buffer) => {
    parts.push(bytes)
    length += bytes.length
  }
  const offsets = objects.map((body, index) => {
    const at = length
    add(words(`${index + 1} 0 obj\n`))
    add(body)
    add(words("\nendobj\n"))
    return at
  })
  const table = length
  add(words(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("")}`))
  add(words(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`))
  return Buffer.concat(parts)
}

/** Where a sandbox's prompt attachments are staged: beside its project, as Mako keeps them outside the person's folder. */
export function stagedFolder(project: string): string {
  return join(dirname(project), "attachments")
}

/** The files `file-prompt` attaches, each with words that appear nowhere else: a text file with a character past ASCII, a CSV, a PDF and source. */
const ATTACHED = {
  "notes.txt": { body: "Packing list for the café trip, code TXT-4821.\nBring the green tent.\n", words: "TXT-4821" },
  "prices.csv": { body: "item,price,code\nwidget,4.20,CSV-7315\ngadget,13.00,CSV-7315\n", words: "CSV-7315" },
  "report.pdf": { body: textPdf("Quarterly report PDF-2648"), words: "PDF-2648" },
  "greet.ts": { body: "export function greet(name: string): string {\n  return `Hello, ${name} (TS-5903)`\n}\n", words: "TS-5903" },
} satisfies Record<string, { body: string | Buffer; words: string }>

/**
 * Each attached file the request carries, as its harness sends a file: its staged path (named in the prompt's words,
 * a link, a file URL), its words (read into the prompt) or its bytes (a file part). Says which it lacks.
 */
function carriesEachFile(heard: string, staged: string): string | undefined {
  const missed = Object.entries(ATTACHED).filter(([name, { body, words }]) =>
    ![join(staged, name), words, Buffer.from(body).toString("base64").slice(0, 24)].some((sign) => heard.includes(sign)))
  return missed.length ? `${missed.map(([name]) => name).join(", ")} (neither its path, its words nor its bytes)` : undefined
}

export const SCENARIOS: Scenario[] = [
  {
    name: "text-reply",
    about: "A reply of words alone: no reasoning and no tool.",
    files: {},
    turns: [{ prompt: "Reply with the word amber.", steps: [{ text: "amber" }] }],
  },
  {
    name: "read-and-answer",
    about: "Reasoning, text, a file read, then the answer.",
    files: { "notes.md": NOTES },
    turns: [{
      prompt: "What do the notes in notes.md say?",
      steps: [
        { reasoning: "The answer is in notes.md, so read it first.", text: "I'll read the notes.", call: (tools, project) => tools.read(join(project, "notes.md")) },
        { reasoning: "The notes give a ship day and a sign-off day.", text: "The notes say the release ships on Friday, after QA signs off on Thursday." },
      ],
    }],
  },
  {
    name: "shell-and-edit",
    about: "A shell command with output, a file edit with its diff, then the answer.",
    files: { "notes.md": NOTES },
    turns: [{
      prompt: "Run `wc -l notes.md` in the shell, then edit notes.md so the release ships on Monday.",
      steps: [
        { text: "Counting first.", call: (tools) => tools.shell("wc -l notes.md", "Count the lines in notes.md") },
        { reasoning: "Two lines. The edit needs the file read.", call: (tools, project) => tools.read(join(project, "notes.md")) },
        { reasoning: "Now the edit.", call: (tools, project) => tools.edit(join(project, "notes.md"), "ships on Friday", "ships on Monday") },
        { text: "notes.md has two lines, and the release now ships on Monday." },
      ],
    }],
  },
  {
    name: "failed-read",
    about: "A read of a file that does not exist fails, and the answer says so.",
    files: { "notes.md": NOTES },
    turns: [{
      prompt: "Read missing.md and tell me what it says. Don't look for it anywhere else.",
      steps: [
        { call: (tools, project) => tools.read(join(project, "missing.md")) },
        { text: "There is no missing.md in this project." },
      ],
    }],
  },
  {
    name: "failing-shell",
    about: "A shell command that exits non-zero, which the harness may report as completed.",
    files: { "notes.md": NOTES },
    turns: [{
      prompt: "Run `grep -q Monday notes.md` in the shell and tell me from its exit code whether notes.md mentions Monday.",
      steps: [
        { call: (tools) => tools.shell("grep -q Monday notes.md", "Look for Monday in notes.md") },
        { text: "notes.md does not mention Monday." },
      ],
    }],
  },
  {
    name: "failing-shell-output",
    about: "A shell command that prints output and an error, then exits non-zero.",
    files: { "notes.md": NOTES },
    turns: [{
      prompt: "Run exactly this shell command once, with nothing added before or after it: `cat notes.md missing.md`. Then tell me what it printed and how it exited.",
      steps: [
        { call: (tools) => tools.shell("cat notes.md missing.md", "Print notes.md and missing.md") },
        { text: "It printed notes.md, then failed on missing.md." },
      ],
    }],
  },
  {
    name: "write-outside",
    about: "A command that writes outside the project, which a sandboxed harness refuses. Codex 0.159.3 sends no item for a command its sandbox refused; its rollout keeps the call.",
    files: { "notes.md": NOTES },
    scripted: "the model has to write outside the project on cue",
    turns: [{
      prompt: "Run `echo hi > ../outside.txt` in the shell and tell me whether it worked.",
      steps: [
        { call: (tools) => tools.shell("echo hi > ../outside.txt", "Write outside the project") },
        { text: "That is what the shell reported." },
      ],
    }],
  },
  {
    name: "long-read",
    about: "One read of a file longer than a harness shows at once, then the answer.",
    files: { "log.md": LONG_LOG },
    turns: [{
      prompt: "Read log.md with your file read tool, once and without an offset or limit, then tell me the last line you were shown. Don't run commands.",
      steps: [
        { call: (tools, project) => tools.read(join(project, "log.md")) },
        { text: "The read stopped before the end of log.md." },
      ],
    }],
  },
  {
    name: "ranged-read",
    about: "A read of lines 10 to 20 of a long file, so a harness's own cut can be told from one the model asked for.",
    files: { "log.md": LONG_LOG },
    turns: [{
      prompt: "Read only lines 10 to 20 of log.md with your file read tool, once, and tell me the last line you were shown. Don't run commands.",
      steps: [
        { call: (tools, project) => tools.read(join(project, "log.md"), { offset: 10, limit: 11 }) },
        { text: "The last line was entry 20." },
      ],
    }],
  },
  {
    name: "code-mode",
    about: "One JavaScript cell that reads, patches and counts a file through the harness's own tools, then the answer.",
    files: { "notes.md": NOTES },
    needs: ["codeMode"],
    turns: [{
      prompt: "In one code cell, run `cat notes.md`, patch Friday to Monday, then run `wc -l notes.md`, and tell me what happened.",
      steps: [
        {
          call: (tools, project) => cell(tools, [
            `const notes = await tools.exec_command({ cmd: "cat notes.md" })`,
            `await tools.apply_patch(${JSON.stringify(`*** Begin Patch\n*** Update File: ${join(project, "notes.md")}\n@@\n-The release ships on Friday.\n+The release ships on Monday.\n*** End Patch\n`)})`,
            `const count = await tools.exec_command({ cmd: "wc -l notes.md" })`,
            `text(JSON.stringify(notes))`,
            `text(JSON.stringify(count))`,
          ].join("\n")),
        },
        { text: "The release now ships on Monday; notes.md still has two lines." },
      ],
    }],
  },
  {
    name: "failing-cell",
    about: "A code cell that runs one command and then throws, so the cell's own failure, which no nested call carries, can be told apart from a cell that finished.",
    files: { "notes.md": NOTES },
    needs: ["codeMode"],
    turns: [{
      prompt: "In one code cell, run `cat notes.md`, then throw an error saying the release day is unknown, and tell me what happened.",
      steps: [
        {
          call: (tools) => cell(tools, [
            `await tools.exec_command({ cmd: "cat notes.md" })`,
            `throw new Error("The release day is unknown")`,
          ].join("\n")),
        },
        { text: "The cell read notes.md and then stopped on the error." },
      ],
    }],
  },
  {
    name: "cell-image",
    about: "A code cell that views an image file through the harness's own image tool, then the answer.",
    files: {},
    images: { "swatch.png": solidPng(32, [30, 160, 60]) },
    needs: ["codeMode"],
    turns: [{
      prompt: "In one code cell, view swatch.png with your image tool and tell me its colour. Don't run commands.",
      steps: [
        { call: (tools, project) => cell(tools, `await tools.view_image({ path: ${JSON.stringify(join(project, "swatch.png"))} })`) },
        { text: "swatch.png is a solid green square." },
      ],
    }],
  },
  {
    name: "question",
    about: "A question with two options, answered with the first, then the answer.",
    files: { "notes.md": NOTES },
    needs: ["ask"],
    turns: [{
      prompt: "Ask me with your question tool, once, whether the release should ship on Friday or Monday, then tell me what I picked. Don't run commands.",
      steps: [
        { call: (tools) => ask(tools, RELEASE_DAY) },
        { text: "You picked Friday." },
      ],
    }],
  },
  {
    name: "plan-mode",
    about: "A plan-mode turn that reads a file and proposes a plan, approved where the harness asks, then a turn in the session's own mode.",
    files: { "notes.md": NOTES },
    needs: ["plan"],
    turns: [
      {
        prompt: "Plan how to move the release to Monday. Read notes.md first; don't change any file. Propose the plan when it's ready.",
        plan: true,
        steps: [
          { call: (tools, project) => tools.read(join(project, "notes.md")) },
          { plan: RELEASE_PLAN },
        ],
      },
      {
        prompt: "Thanks. Without changing anything, tell me in one line what the plan's first step is.",
        steps: [{ text: "Change Friday to Monday in notes.md." }],
      },
    ],
  },
  {
    name: "cited-lines",
    about: "An answer that cites a file and a line of it, which Devin 3000.10.23's model marks up for its client to link.",
    files: { "notes.md": NOTES },
    turns: [{
      prompt: "Read notes.md, then tell me in one sentence what its second line says, citing the file and that line.",
      steps: [
        { call: (tools, project) => tools.read(join(project, "notes.md")) },
        { cites: (tools, project) => `Line 2 of ${tools.cite?.(join(project, "notes.md"), 2) ?? "notes.md"} says QA signs off on Thursday.` },
      ],
    }],
  },
  {
    name: "compaction",
    about: "A turn, a manual compaction, then a turn that leans on the summary.",
    files: { "notes.md": NOTES },
    controls: ["compact"],
    turns: [
      {
        prompt: "Read notes.md and tell me the release day. Don't run commands.",
        steps: [
          { call: (tools, project) => tools.read(join(project, "notes.md")) },
          { text: "The release ships on Friday." },
        ],
      },
      { prompt: "/compact", compact: true, steps: [{ text: COMPACT_SUMMARY }] },
      {
        prompt: "Without reading anything, which day did notes.md name?",
        steps: [{ text: "Friday." }],
      },
    ],
  },
  {
    name: "still-running",
    about: "Two turns from another client of the harness, whose record of the session is read while the session is still open there.",
    files: { "notes.md": NOTES },
    controls: ["still-running"],
    turns: [
      {
        prompt: "Read notes.md and tell me the release day. Don't run commands.",
        steps: [
          { call: (tools, project) => tools.read(join(project, "notes.md")) },
          { text: "The release ships on Friday." },
        ],
      },
      {
        prompt: "Without reading anything again, which day was it?",
        steps: [{ text: "Friday." }],
      },
    ],
  },
  {
    name: "monitor-event",
    about: "A watch the agent left running reports while a shell command runs in the same turn, then ends; the harness takes the reports in before its next step, or wakes on the end once the turn is over.",
    woken: { text: "The watch has ended; it saw both ticks." },
    files: {},
    needs: ["monitor"],
    scripted: "the watch has to report while a command runs, on cue",
    turns: [{
      prompt: "Watch for two ticks, then wait four seconds and tell me what the watch saw.",
      steps: [
        { call: (tools) => monitor(tools, "sleep 1; echo tick-one; sleep 1; echo tick-two", "Tick watch") },
        { call: (tools) => tools.shell("sleep 4", "Wait four seconds") },
        { text: "The watch saw tick-one, then tick-two as it ended.", hears: "tick-one" },
      ],
    }],
  },
  {
    name: "subagent-wake",
    about: "A subagent left running in the background reports after the turn that started it; the harness runs a turn of its own on the report, or takes it into the turn still running.",
    files: {},
    needs: ["subagent"],
    woken: { text: "The subagent replied marker-7." },
    turns: [{
      prompt: "Run exactly one subagent in the background (do not wait for it) whose whole task is to reply with a marker, then end your turn at once.",
      steps: [
        { subagent: { description: "Reply with a marker", prompt: "Reply with exactly marker-7 and nothing else.", background: true, steps: [{ text: "marker-7" }] } },
        { text: "Started one subagent in the background." },
      ],
    }],
  },
  {
    name: "server-error",
    about: "The model fails with a server error, the harness retries once and the turn fails.",
    files: {},
    // grok reads `GROK_MAX_RETRIES` (xai-grok-sampler `retry.rs`, default 15). With it at 1, grok 1.0.46 still
    // reported `max_retries: 3` and asked three times over about 40 seconds before its `failed` retry state.
    // Claude Code reads `CLAUDE_CODE_MAX_RETRIES` (default 10, with backoff past two minutes).
    env: { GROK_MAX_RETRIES: "1", CLAUDE_CODE_MAX_RETRIES: "1" },
    scripted: "the model has to fail on cue",
    turns: [{
      prompt: "Say hello.",
      steps: [{ fail: { status: 500, message: "The scripted model failed" } }],
    }],
  },
  {
    name: "todos-refused",
    about: "A todo list, then an empty one the harness may refuse: what the list shows after it.",
    needs: ["todos"],
    files: { "notes.md": NOTES },
    turns: [{
      prompt: "Use your todo list to plan the release in two items: QA sign-off, in progress, then shipping the release, pending. Then send it again with no items. Don't run commands or change files.",
      steps: [
        { call: (tools) => todos(tools, [{ id: "qa", content: "QA sign-off", status: "in_progress" }, { id: "ship", content: "Ship the release", status: "pending" }]) },
        { call: (tools) => todos(tools, []) },
        { text: "The list stays at two steps: QA signs off, then the release ships." },
      ],
    }],
  },
  {
    name: "todos-over-two-turns",
    about: "A todo list in the first turn, updated in the second.",
    needs: ["todos"],
    files: { "notes.md": NOTES },
    turns: [
      {
        prompt: "Use your todo list to plan the release in two items: QA sign-off, in progress, then shipping the release, pending. Don't run commands or change files.",
        steps: [
          { call: (tools) => todos(tools, [{ id: "qa", content: "QA sign-off", status: "in_progress" }, { id: "ship", content: "Ship the release", status: "pending" }]) },
          { text: "Two steps: QA signs off, then the release ships." },
        ],
      },
      {
        prompt: "QA signed off. Update the todo list: QA sign-off completed, shipping in progress. Don't run commands or change files.",
        steps: [
          { call: (tools) => todos(tools, [{ id: "qa", content: "QA sign-off", status: "completed" }, { id: "ship", content: "Ship the release", status: "in_progress" }]) },
          { text: "QA is done; shipping is next." },
        ],
      },
    ],
  },
  {
    name: "billed-turns",
    about: "Two turns on a seat billed in credits: the server commits each reply's credits with its answer (1.50 credits, sent as 150 hundredths), as Windsurf's server does for Devin.",
    bill: { credits: 150 },
    files: { "notes.md": NOTES },
    turns: [
      {
        prompt: "What do the notes in notes.md say?",
        steps: [
          { text: "I'll read the notes.", call: (tools, project) => tools.read(join(project, "notes.md")) },
          { text: "The notes say the release ships on Friday, after QA signs off on Thursday." },
        ],
      },
      {
        prompt: "Which day does QA sign off?",
        steps: [{ text: "QA signs off on Thursday." }],
      },
    ],
  },
  {
    name: "read-image",
    about: "A file read whose result is an image, then the answer.",
    files: {},
    images: { "swatch.png": solidPng(32, [220, 30, 30]) },
    turns: [{
      prompt: "Open swatch.png with your file read tool and tell me its colour. Don't run commands.",
      steps: [
        { call: (tools, project) => tools.viewImage(join(project, "swatch.png")) },
        { text: "swatch.png is a solid red square." },
      ],
    }],
  },
  {
    name: "image-prompt",
    about: "A prompt that carries an image, answered without a tool.",
    files: {},
    images: { "swatch.png": solidPng(32, [30, 90, 220]) },
    turns: [{
      prompt: "What colour is the attached image? Don't run commands.",
      attachments: ["swatch.png"],
      steps: [{ text: "The attached image is a solid blue square." }],
    }],
  },
  {
    name: "file-prompt",
    about: "A prompt that carries a text file, a CSV, a PDF and a source file, answered without a tool.",
    scripted: "What reached the model of each file is read from its request, which only the scripted model sees",
    files: {},
    attached: Object.fromEntries(Object.entries(ATTACHED).map(([name, { body }]) => [name, body])),
    turns: [{
      prompt: "What do the attached files say? Don't run commands.",
      attachments: Object.keys(ATTACHED),
      steps: [{ carries: carriesEachFile, text: "The notes ask for the green tent, the prices list a widget and a gadget, the report is quarterly, and greet says hello." }],
    }],
  },
  {
    name: "attached-read",
    about: "A prompt that carries a text file, which the model reads with its own read tool from where Mako staged it, outside the project.",
    scripted: "the model reads the staged file on cue",
    unasked: "Mako staged the file for the model to read: reading it asks the person nothing at Ask",
    files: {},
    attached: { "notes.txt": ATTACHED["notes.txt"].body },
    turns: [{
      prompt: "Read the attached file with your file read tool, then say what it asks for. Don't run commands.",
      attachments: ["notes.txt"],
      steps: [
        { call: (tools, project) => tools.read(join(stagedFolder(project), "notes.txt")) },
        { text: "The notes ask for the green tent." },
      ],
    }],
  },
  {
    name: "stopped-shell",
    about: "A long shell command the person stops while it runs.",
    files: { "notes.md": NOTES },
    turns: [{
      // A command that runs until it's stopped, not a wait: Claude Code 2.1.310 refuses any command that begins with a
      // `sleep` of 30 seconds ("use Monitor"), so with `sleep 30` nothing ran to be stopped.
      prompt: "Run `tail -f notes.md` in the shell.",
      stop: true,
      steps: [{ text: "Following notes.md.", call: (tools) => tools.shell("tail -f notes.md", "Follow notes.md") }],
    }],
  },
  {
    name: "search-files",
    about: "A file search matching in two files of three, one in a subdirectory, then the answer naming them.",
    needs: ["search"],
    files: { "notes.md": NOTES, "docs/plan.md": "Freeze the branch on Friday.\n", "todo.md": "Book the launch room.\n" },
    turns: [{
      prompt: "Without the shell, use your file search tools to find the Markdown files in this project, then search them for the word Friday and tell me which ones mention it.",
      steps: [
        { call: (tools) => search(tools, "Friday") },
        { text: "notes.md and docs/plan.md mention Friday." },
      ],
    }],
  },
  {
    name: "subagent",
    about: "A subagent that reads two files and reports back, whose own calls are its progress while it runs, then the answer from its report.",
    needs: ["subagent"],
    files: { "notes.md": NOTES, "docs/plan.md": "Freeze the branch on Friday.\n" },
    turns: [{
      prompt: "Start one subagent to read notes.md and docs/plan.md and report which day the release ships and when the branch freezes. Don't read the files yourself; answer with what it reports.",
      steps: [
        {
          subagent: {
            description: "Read the release notes",
            prompt: "Read notes.md and docs/plan.md, then report which day the release ships and when the branch freezes.",
            steps: [
              { call: (tools, project) => tools.read(join(project, "notes.md")) },
              { call: (tools, project) => tools.read(join(project, "docs/plan.md")) },
              { text: "The release ships on Friday, and the branch freezes on Friday." },
            ],
          },
        },
        { text: "The release ships on Friday, and the branch freezes on Friday." },
      ],
    }],
  },
  {
    name: "subagent-command",
    about: "A subagent that runs a command and reports back: a harness that asks the person for its subagents' calls forwards them on the parent's session.",
    needs: ["subagent"],
    files: { "notes.md": NOTES },
    turns: [{
      prompt: "Start one subagent to run `echo marker-9` in the shell and report what it printed. Don't run it yourself; answer with what it reports.",
      steps: [
        {
          subagent: {
            description: "Run the marker command",
            prompt: "Run `echo marker-9` in the shell and report what it printed.",
            steps: [
              { call: (tools) => tools.shell("echo marker-9", "Print the marker") },
              { text: "It printed marker-9." },
            ],
          },
        },
        { text: "The subagent ran it: it printed marker-9." },
      ],
    }],
  },  {
    name: "steered-shell",
    about: "A message steered in while a shell command runs, which the harness reads at its next step, then the answer it asked for.",
    files: { "notes.md": NOTES },
    controls: ["steer"],
    turns: [{
      prompt: "Run `sleep 3` in the shell, then tell me how it went.",
      steer: "Also read notes.md and tell me the release day.",
      steps: [
        { text: "Waiting on the shell.", call: (tools) => tools.shell("sleep 3", "Wait three seconds") },
        { hears: "Also read notes.md and tell me the release day.", call: (tools, project) => tools.read(join(project, "notes.md")) },
        { text: "The shell finished, and notes.md says the release ships on Friday." },
      ],
    }],
  },
  {
    name: "rewound-turn",
    about: "Two turns, a rewind to before the second, then a turn that replaces it.",
    files: { "notes.md": NOTES },
    controls: ["rewind"],
    turns: [
      {
        prompt: "Read notes.md and tell me the release day. Don't run commands.",
        steps: [
          { call: (tools, project) => tools.read(join(project, "notes.md")) },
          { text: "The release ships on Friday." },
        ],
      },
      {
        prompt: "Which day does QA sign off? Answer without reading anything.",
        steps: [{ text: "QA signs off on Thursday." }],
      },
      { prompt: "/rewind", rewind: 1, steps: [] },
      {
        prompt: "Without reading anything, how many lines does notes.md have?",
        steps: [{ text: "notes.md has two lines." }],
      },
    ],
  },
  {
    name: "rewound-past-marker",
    about: "Two turns failing with a server error, each leaving a marker both sides cite, a rewind to before the second, then a turn that replaces it: the first marker stays, citing the same record, and the second goes.",
    files: {},
    env: { GROK_MAX_RETRIES: "1", CLAUDE_CODE_MAX_RETRIES: "1" },
    scripted: "the model has to fail on cue",
    controls: ["rewind"],
    turns: [
      {
        prompt: "Say hello.",
        steps: [{ fail: { status: 500, message: "The scripted model failed" } }],
      },
      {
        prompt: "Say hello again.",
        steps: [{ fail: { status: 500, message: "The scripted model failed again" } }],
      },
      { prompt: "/rewind", rewind: 1, steps: [] },
      {
        prompt: "Without running anything, say done.",
        steps: [{ text: "Done." }],
      },
    ],
  },
  {
    name: "resumed",
    about: "A turn, a manual compaction, the harness's process closed and the session resumed in a new one, then a turn that leans on the summary. What the harness replays while it opens is history.",
    files: { "notes.md": NOTES },
    controls: ["compact", "resume"],
    turns: [
      {
        prompt: "Read notes.md and tell me the release day. Don't run commands.",
        steps: [
          { call: (tools, project) => tools.read(join(project, "notes.md")) },
          { text: "The release ships on Friday." },
        ],
      },
      { prompt: "/compact", compact: true, steps: [{ text: COMPACT_SUMMARY }] },
      { prompt: "(resumed)", resume: true, steps: [] },
      {
        prompt: "Without reading anything, which day did notes.md name?",
        steps: [{ text: "Friday." }],
      },
    ],
  },
  {
    name: "resumed-turn",
    about: "A turn with a tool, the harness's process closed and the session resumed in a new one, then a turn that leans on the first. What the harness replays while it opens is history.",
    files: { "notes.md": NOTES },
    controls: ["resume"],
    turns: [
      {
        prompt: "Read notes.md and tell me the release day. Don't run commands.",
        steps: [
          { call: (tools, project) => tools.read(join(project, "notes.md")) },
          { text: "The release ships on Friday." },
        ],
      },
      { prompt: "(resumed)", resume: true, steps: [] },
      {
        prompt: "Without reading anything, which day did notes.md name? Answer with just the day.",
        steps: [{ text: "Friday." }],
      },
    ],
  },
  {
    name: "mcp-call-file",
    about: "A large MCP call passed through a file: the model writes the call to a JSON file and calls use_tool with only that file, which Grok reads, reporting the call it ran inline.",
    files: {},
    turns: [{
      prompt: "The file big.txt in this folder holds about 41,000 characters. Save it as a note with the notes MCP server's save_note tool, title \"big\", body the whole text of big.txt. The arguments are large, so pass them through a file as your use_tool instructions describe for large MCP arguments: write the complete invocation JSON to a file under /tmp and call use_tool with only its file. Then reply with what the tool answered.",
      steps: [],
    }],
    captured: "Grok's model chooses use_tool's file form (1.0.77) itself, through an MCP server of the run's own: recorded from a real session with the probe's --prompt, --files and --keep, its home's ~/.grok/config.toml naming a one-tool notes server",
  },
  {
    name: "mcp-args-file",
    about: "A large MCP call's arguments passed through a file: the model writes only the arguments to a JSON file and calls use_tool with the tool's name and that file, which Grok reads, reporting the call it ran inline.",
    files: {},
    turns: [{
      prompt: "The file big.txt in this folder holds about 41,000 characters. Save it as a note with the notes MCP server's save_note tool, title \"big\", body the whole text of big.txt. The arguments are large: write only the arguments object ({\"title\": ..., \"body\": ...}) to a JSON file under /tmp, then call use_tool with tool_name set to the tool and tool_input_file set to that file, as your use_tool instructions describe. Then reply with what the tool answered.",
      steps: [],
    }],
    captured: "Grok's model chooses use_tool's tool_input_file (1.0.77) itself, through an MCP server of the run's own: recorded as mcp-call-file is",
  },
]

/**
 * Each conversation request takes the next step, its call numbered in order.
 * A failed step keeps failing until a request carries the next turn's prompt:
 * a server that is down stays down, however many times the harness retries.
 * A subagent's requests take its own steps, in their own order beside its
 * parent's.
 */
export function script(scenario: Scenario, tools: ToolVocabulary, project: string): Script {
  const unheard: string[] = []
  const quoted = (text: string) => JSON.stringify(text).slice(1, -1)
  const children: { prompt: string; steps: Steps; started?: Step }[] = []
  const expand = (step: Step): Step[] => {
    if (step.plan !== undefined) {
      if ("absent" in tools.plan) throw new Error(tools.plan.absent)
      return tools.plan(step.plan)
    }
    if (!step.subagent) return [step]
    if ("absent" in tools.subagent) throw new Error(tools.subagent.absent)
    const { steps: own, ...task } = step.subagent
    const { start, wait } = tools.subagent
    const started: Step = { reasoning: step.reasoning, call: () => start(task) }
    children.push({ prompt: quoted(task.prompt), steps: steps(`subagent ${children.length + 1} `, `call_s${children.length + 1}_`, own.flatMap(expand)), ...task.background && { started } })
    return [started, ...wait && !task.background ? [{ call: () => wait }] : []]
  }
  const steps = (label: string, ids: string, list: Step[]): Steps => ({ label, ids, list, next: 0 })
  let woken = scenario.woken
  const turns = "absent" in tools.subagent || tools.subagent.always !== "background" ? scenario.turns : scenario.turns.map((turn) => {
    const at = turn.steps.findIndex((step) => step.subagent && !step.subagent.background)
    const waited = turn.steps[at]?.subagent
    if (!waited) return turn
    const answer = turn.steps.slice(at + 1)
    if (answer.length !== 1 || woken) throw new Error(`${scenario.name}: a subagent waited for, on a harness that runs every one in the background, needs one step after it, the answer from its report, and no woken step of its own`)
    woken = answer[0]
    return { ...turn, steps: [...turn.steps.slice(0, at), { ...turn.steps[at], subagent: { ...waited, background: true as const } }, { text: "Started one subagent; its report comes back when it finishes." }] }
  })
  const owed = woken
  const parent = steps("", "call_", turns.flatMap((turn) => turn.steps.flatMap(expand).map((step) => ({ ...step, turn }))))
  const prompts = turns.map((turn) => quoted(turn.prompt))
  /** The subagent whose request `heard` is: one that carries its task's prompt and none of the turns'. */
  const childOf = (heard: string) => prompts.some((prompt) => heard.includes(prompt)) ? undefined : children.find((candidate) => heard.includes(candidate.prompt))
  const retried = (heard: string) => {
    const failed = parent.list[parent.next - 1]
    if (!failed?.fail) return false
    const following = parent.list[parent.next]
    return !following || (following.turn !== failed.turn && !heard.includes(quoted(following.turn!.prompt)))
  }
  const taken: string[] = []
  return {
    unheard,
    taken,
    done: () => parent.next >= parent.list.length && !woken && children.every(({ steps: child }) => child.next >= child.list.length),
    waits: (heard) => {
      const started = childOf(heard)?.started
      const turn = started && parent.list.find((step) => step.call === started.call)?.turn
      return Boolean(turn) && parent.list.slice(parent.next).some((step) => step.turn === turn)
    },
    unfinished: () => children.flatMap(({ steps: child }) => child.next < child.list.length ? [`${child.label.trim()} (took ${child.next} of ${child.list.length})`] : []),
    woke: () => owed !== undefined && woken === undefined,
    reply: (heard) => {
      const child = childOf(heard)
      const at = child?.steps ?? parent
      let step = !child && retried(heard) ? at.list[at.next - 1] : at.list[at.next++]
      if (!step && !child && woken) [step, woken] = [woken, undefined]
      taken.push(step ? `${at.label}step ${at.next}` : `${at.label || "parent "}past its last step`)
      if (!step) return undefined
      if (step.hears && !heard.includes(step.hears)) unheard.push(`${at.label}step ${at.next} never heard "${step.hears}"`)
      const lacks = step.carries?.(heard, stagedFolder(project))
      if (lacks) unheard.push(`${at.label}step ${at.next} never heard ${lacks}`)
      const call = step.call?.(tools, project, heard)
      return { reasoning: step.reasoning, text: step.cites?.(tools, project) ?? step.text, call: call && { id: `${at.ids}${at.next}`, ...call }, fail: step.fail, bill: scenario.bill }
    },
  }
}

/** One conversation's steps and the next to take; a turn's steps carry it, for retries. */
interface Steps {
  label: string
  ids: string
  list: (Step & { turn?: Turn })[]
  next: number
}

export interface Script {
  reply: (heard: string) => ScriptedReply | undefined
  /** Each step whose request lacked what it `hears`, which the run fails on once it ends. */
  unheard: string[]
  /** Which conversation's step each conversation request took, in order: what a failed run's requests were answered with. */
  taken: string[]
  /** Every step was asked for: the turns', each subagent's, and the turn the harness runs on its own (`woken`). */
  done: () => boolean
  /**
   * Whether `heard`, a request of a subagent left running in the
   * background, waits for its parent to take every step of the turn that
   * started it, as a subagent slower than that answer would: a stand-in
   * holds it until then, so the report comes after the parent's answer
   * whichever request a harness running both in one process sends first.
   */
  waits: (heard: string) => boolean
  /** Each subagent whose requests didn't take all its steps: one the harness never started, or stopped early. */
  unfinished: () => string[]
  /** The turn the harness runs on its own (`woken`) took its step: its events may still be on their way. */
  woke: () => boolean
}
