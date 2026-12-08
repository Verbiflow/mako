import type { ToolKind } from "../tool-identity.js"
import type { RecordEncoding } from "../record-files.js"
import type { StreamDifference } from "../stream-merge.js"

/**
 * What one harness calls things, declared once: every built-in tool by its
 * exact native name, the other names the same tool goes by in the harness's
 * stores or older versions, and how it names an MCP server's tools.
 *
 * The live decoder, the saved-history readers, the window and the audits all
 * read a harness's tools through this, so a renamed or added tool is one
 * line here. Each declaration says what it was last checked against; when
 * the harness reports or records a tool it doesn't declare, the host logs it
 * (`native event not handled`, kind `tool <name>`) and `audit:tools` lists it.
 */
export interface HarnessVocabulary<Tool extends string = string> {
  harness: string
  /** The native version these names were last checked against, when, and from what. */
  checked: { version: string; on: string; against: string }
  tools: { readonly [Name in Tool]: NativeTool }
  /**
   * A kind of tool the harness defines none of, with what it does instead, as its newest
   * recorded definitions (scripts/fixtures/native-tools) show: its calls of that kind are
   * another kind's rows, such as a search that runs as a command.
   */
  lacks?: { readonly [Kind in ToolKind]?: string }
  /** How the harness names tool `t` on MCP server `s`, besides Mako's own `mcp__s__t`. */
  mcp: readonly McpNaming[]
  /**
   * Why a tool `tools` doesn't name reads as its name alone, never by one of its arguments: the harness's arguments
   * are its own and their order says nothing (agy's `schedule` read "Tool 600" from its `DurationSeconds`).
   */
  unknownByName?: string
  concepts: HarnessConcepts
  storage: HarnessStorage
  /**
   * How a call's result says the harness refused it before it ran (a person
   * declined, a hook or a guard blocked it): patterns of the output's start.
   * Such a call's effects are reported `refused`.
   */
  refusals?: readonly RegExp[]
  /**
   * The modules under `providers/` that read this harness's saved records, where its translation's fingerprint
   * starts (`translator.ts`); `providers/<harness>` unless it says otherwise.
   */
  readers?: readonly string[]
}

/**
 * A path the harness reads. `~/…` is under the home directory; anything else
 * is relative to a project directory, walked as `instructions.order` says.
 */
export type ConceptPath = string

/**
 * How a harness reads a project's instruction files, as proven on its build (`npm run harness:instructions`). Mako
 * reads it at launch to hand over what the harness won't load itself (`instruction-reach.ts`).
 */
export interface InstructionReading {
  /** Names looked for in each project directory. */
  files: readonly string[]
  /** Folders of rule files, in each project directory. */
  rules: readonly ConceptPath[]
  /** Files and folders read for every project. */
  user: readonly ConceptPath[]
  /** Which directories load and in what order. */
  order: string
  /** How far up from the working directory `files` load: to the filesystem's root, to the repository's root, or the working directory alone. */
  walk: "filesystem" | "repository" | "working-directory"
  /** A folder's files below the working directory: loaded at the start, once the agent touches the folder, or never. */
  below: "eager" | "lazy" | "never"
  /** Whose `@path` imports it expands: every file's, only those of files at or below the working directory, or none. */
  imports: "every-file" | "at-or-below-working-directory" | "none"
  /** A name read only where another isn't, in the same folder (Codex's AGENTS.override.md) or anywhere in the project (Claude Code's CLAUDE.md). */
  onlyWithout?: Readonly<Record<string, { name: string; in: "folder" | "project" }>>
  /** The bytes it reads of each project file, or of them all together, before it cuts the rest. */
  limit?: { bytes: number; of: "each" | "all" }
  /** A file the repository's `.gitignore` ignores isn't read, such as a personal CLAUDE.local.md. */
  skipsIgnored?: true
  /** Project files load only in a folder the person trusted in the harness. */
  trusted?: true
}

/**
 * What a harness reads and reports beyond its tools, from its own types,
 * docs and binary. `npm run harness:self-report -- <harness>` probes the
 * installed build for the file names and hook events declared here, and
 * `npm run harness:concepts` generates the concept-by-harness reference from
 * these and the live drivers. A folder Mako writes into for a harness must be
 * one the harness reads (`test-harness-concepts.ts`).
 */
export interface HarnessConcepts {
  checked: { version: string; on: string; against: string }
  instructions: InstructionReading

  hooks: {
    config: readonly ConceptPath[]
    events: readonly string[]
    /** The event names are built at run time, so the binary can't be searched for them. */
    composed?: true
    control: string
  } | ConceptAbsent
  skills: readonly ConceptPath[]
  commands: { folders: readonly ConceptPath[]; note?: string } | ConceptAbsent
  agents: readonly ConceptPath[]
  mcpConfig: readonly ConceptPath[]
  output: {
    /** The protocol Mako drives it over. */
    live: string
    /** Output formats of a one-shot run. */
    headless: readonly string[]
  }
  /** How its model catalog is read. */
  models: string
}

/**
 * How a harness keeps a session's record: what its reader must do so each
 * session reads whole, once, and as the harness itself shows and resumes
 * it. Each answer is one of a closed set, and each member is read one way
 * across harnesses, so a new harness answers these questions instead of
 * someone finding them in their store:
 *
 * - `encodings`: each encoding a record's file is written in, which the
 *   shared byte source reads (`record-files.ts`). Offsets and sizes count
 *   plain bytes in all of them, and `walkRecordFiles` lists a record once
 *   whichever it is in at the moment.
 * - `history`: each way a session's history departs from its record's own
 *   lines in order (`HistoryLayout`), with the native field that marks it.
 * - `stream`: what its live transport and its record each hold that the
 *   other doesn't, by design (`StreamDifference`). Mako merges the two
 *   (`stream-merge.ts`): a stream-only entry declared here stays in the
 *   history, and any difference not declared is logged with both sides.
 *   `scripts/test-stream-merge.ts` proves each against the decode pairs.
 *
 * `packages/sessions/test/record-storage.mjs` fails on a declared answer
 * without a proof against a store built for it.
 */
export interface HarnessStorage {
  /** The native version these answers were last checked against, when, and from what. */
  checked: { version: string; on: string; against: string }
  /** Where and how it keeps its sessions, in words. */
  where: string
  encodings: readonly RecordEncoding[]
  history: { readonly [Layout in HistoryLayout]?: string }
  stream: readonly StreamDifference[]
}

/**
 * Where a session's history departs from its record's own lines in order:
 *
 * - `continues`: the record starts where an earlier one stops, and names it
 *   and where its history ends. The earlier stretch is read first
 *   (`readLineage`), as far as a chain of them goes.
 * - `branches`: the record is a tree, and the conversation is the path to
 *   the node the harness marks current; what branched off it was abandoned.
 * - `rewinds`: a marker in the record takes the conversation back to an
 *   earlier point; what came between is dropped.
 * - `holds-undo`: undone messages stay in the record behind a marker until
 *   the next prompt deletes them, and are hidden while it stands.
 * - `copies`: a fork copies its source's history and names the source, so
 *   it reads whole on its own, with the source as its parent.
 * - `generations`: a session can be kept in two generations of the store at
 *   once; the one the harness wrote last is read.
 */
export type HistoryLayout = "continues" | "branches" | "rewinds" | "holds-undo" | "copies" | "generations"

export interface ConceptAbsent {
  absent: string
}

export interface NativeTool {
  kind: ToolKind
  label?: string
  keys?: FieldKeys
  wraps?: ArgumentWrapper | ScriptWrapper
  /** The same tool under other names: another surface's store, or an older version. */
  aliases?: readonly string[]
  /**
   * Why the harness's newest recorded definitions (scripts/fixtures/native-tools)
   * don't carry this tool, which then still decodes from older stores or other setups.
   */
  unlisted?: string
  /** How its calls read as effects beyond what its kind says (`tool-effect-reading.ts`). */
  effects?: EffectReading
}

/**
 * How a tool takes part in work that outlives its call, which the transcript draws one way whatever the harness: a
 * command is one row named by its command, every later read, input and stop of it folded into that row, and a
 * subagent is one agent card. A tool's kind says most of it (`backgroundCall`): a `shell` starts a command and an
 * `agent` an agent; `shell-output`, `shell-input` and `shell-stop` read, write to and stop a command, and
 * `agent-wait` and `agent-message` read and write to an agent, each naming it by a common argument (`shell_id`,
 * `task_id`, `session_id`, `agent_id`…). A harness declares what a tool's kind doesn't say in `BACKGROUND_ROLES`
 * (`harnesses/background.ts`), apart from its vocabulary so the window reads it only once it draws such a row:
 *
 * - `handle`: where a call names the work for the calls that act on it later: argument keys (Devin's `exec` names its
 *   shell), and for a call that starts work, a pattern of its result whose first group is the handle ("running in
 *   background with ID: b1x2").
 * - `acts`: what it does to earlier work: `read` its output, give it `input`, `stop` it, or `list` all of it, naming
 *   none. `by` names an argument whose value says which, for one tool that does them all (agy's `manage_task`); a
 *   value it doesn't map reads.
 * - `on`: the work it acts on, where its kind doesn't say; `either` for a tool that reads commands and agents alike.
 * - `input`: the argument holding what an `input` writes; a call that writes nothing only reads (Codex's poll).
 * - `over`: for a stop, a pattern of the answer the harness fails it with when the work had already finished (agy's
 *   `task is not running (status: DONE)`): what it asked for was already so, which its row says calmly.
 *
 * `npm run harness:checklist` lists each harness's (`HARNESS_CONTRACT.backgroundRows`).
 */
export interface BackgroundRole {
  handle?: { args?: EffectKeys; result?: RegExp }
  acts?: BackgroundAct
  by?: { key: string; values: { readonly [Value in string]?: BackgroundAct } }
  on?: BackgroundWork | "either"
  input?: string
  over?: RegExp
}

export type BackgroundWork = "command" | "agent"
export type BackgroundAct = "read" | "input" | "stop" | "list"

/**
 * Where a tool's call states what it did to the machine. A key names a
 * field of the call's arguments, or of what the harness returned when it
 * starts `result.`; a dotted key reaches into a nested object, and a list
 * is tried in order. A tool declares only what its kind doesn't say: by
 * kind alone a shell reports its command, and a read, edit, write or
 * delete the file its arguments name.
 */
export interface EffectReading {
  /** An edit's replacements: its old and new text and its replace-all flag, or a list of such edits under `list`. */
  edits?: { old: EffectKeys; new: EffectKeys; all?: EffectKeys; list?: string }
  /** A whole-file write's content. */
  content?: EffectKeys
  /** A patch the call applies, in Codex's envelope or as a unified diff, of one or more files. */
  patch?: EffectKeys
  /** The exact change as the result reports it, with line numbers. */
  reported?: ReportedChange
  /** A command's folder, its exit code, and whether it runs in the background (`true`: always). */
  cwd?: EffectKeys
  exitCode?: EffectKeys
  /** A command's exit code in the text it answered with, the code its first group. */
  exitText?: RegExp
  background?: EffectKeys | true
  /** A script's own record of the tools it called: a list of `{ tool, input }`. */
  calls?: EffectKeys
  /** The call's ACP `diff` content holds whole files, not just the text it replaced. */
  wholeDiffs?: true
}

export type EffectKeys = string | readonly string[]

/**
 * How a result states a change exactly:
 * - `hunks`: unified-diff hunks as objects (`oldStart`, `oldLines`, `newStart`,
 *   `newLines`, `lines`); `created` names the field saying the file was new.
 * - `unified`: a unified diff as text, its `---`/`+++` header included.
 * - `files`: a list of `{ file, patch, status }`, one per file the call changed.
 * - `edited-files`: `{ files: [{ filePath, hunks, created?, deleted? }] }`,
 *   files a command changed as the harness saw them.
 */
export type ReportedChange =
  | { form: "hunks"; key: EffectKeys; created?: { key: EffectKeys; value: string } }
  | { form: "unified" | "files" | "edited-files"; key: EffectKeys }

/**
 * `s__t` is Grok's, `s.t` Codex's and Devin's saved form, `s: t` Codex's live
 * form, and `s-t` Cursor's stores, where the tool is everything after the
 * last hyphen.
 */
export type McpNaming = "s__t" | "s.t" | "s: t" | "s-t"

export type ToolField = "path" | "command" | "pattern" | "query" | "url" | "description" | "prompt" | "code"

export type FieldKeys = { readonly [Name in ToolField]?: readonly string[] }

/** Another tool runs inside this one, named and argued by these keys. */
export interface ArgumentWrapper {
  form: "arguments"
  tool: string
  args: string
  server?: string
  /** A server name that means the harness's own built-in tools. */
  builtin?: string
  /** This native projection retains the exact server/tool title when input is clipped. */
  titleRoute?: true
  /**
   * Keys naming a JSON file that holds the arguments (`args`) or the whole call (`call`) in their place. The harness
   * reads it and reports the call it ran; until it does, the call says where its arguments are.
   */
  files?: { args?: string; call?: string }
}

/** A script calls the real tools; the script is under `key`, or is the whole input. */
export interface ScriptWrapper {
  form: "script"
  key?: string
  /**
   * Each call the script makes draws as its own row, so a row of the script
   * is the script itself, named by what it ran, never a second row for one
   * of its calls.
   */
  callsShown?: true
}

/** Keeps a declaration's tool names as literal keys, so a harness SDK's own tool list can be checked against them. */
export function defineVocabulary<const Tool extends string>(vocabulary: HarnessVocabulary<Tool>): HarnessVocabulary<Tool> {
  return vocabulary
}
