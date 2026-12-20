import { createElement, useContext, useEffect, useState, type ComponentType } from "react"
import { editLines, fileLines, type DiffLine } from "@/lib/tool-diff"
import { useVisible } from "@/components/transcript/use-visible"
import { Prose } from "@/components/transcript/markdown"
import { type ToolCall, type ToolViewProps } from "@/extend/slots"
import { Ending, Output } from "@/components/transcript/tool-row"
import { workKit } from "@/components/transcript/work-kit"
import type { MakoToolGroup, ToolKind } from "@mako/sessions/tool-identity"
import {
  argAt,
  editsOf,
  normalizeToolOutput,
  parseToolExecutionOutput,
  subagentResultText,
  subagentStanding,
  writtenText,
} from "@/lib/tools"
import { cn } from "@/lib/utils"
import { callEntryId } from "@/lib/entry-messages"
import { rosterStanding } from "@/lib/agent-groups"
import type { NativeAgent } from "@/lib/types"
import { useAcpConversation } from "@/state/acp-state"
import { openTranscript, opensTranscript } from "@/state/native-transcripts"
import { useTranscriptSource } from "@/components/transcript/source-context"
import { fileDir, fileName } from "@/lib/format"
import {
  AppWindowIcon,
  ArrowLeftRightIcon,
  BookOpenIcon,
  BotIcon,
  BrainIcon,
  CloudIcon,
  CodeIcon,
  FolderGit2Icon,
  GitPullRequestIcon,
  HistoryIcon,
  NetworkIcon,
  ScrollTextIcon,
  ScanSearchIcon,
  CircleHelpIcon,
  FolderInputIcon,
  Trash2Icon,
  ClockIcon,
  FilePenLineIcon,
  FilePlusIcon,
  FileTextIcon,
  FolderTreeIcon,
  GlobeIcon,
  ImageIcon,
  ListChecksIcon,
  MonitorCogIcon,
  PlugIcon,
  SearchIcon,
  SquareTerminalIcon,
  WrenchIcon,
} from "lucide-react"
import { Shimmer } from "@/components/ui/shimmer"
import { usePrefs } from "@/state/prefs"
import { useBackgroundLinks } from "@/lib/background-links"
import { backgroundWorkCode } from "@/desk/pieces"
import { codeHighlights, type CodeLines } from "@/lib/highlight-client"
import { fileLanguage } from "@/lib/file-kinds"
import { ChatStyleContext } from "@/components/transcript/chat-style"

/** Icon by kind, so the transcript is scannable without reading labels. */
const ICONS = {
  shell: SquareTerminalIcon,
  "shell-output": SquareTerminalIcon,
  "shell-input": SquareTerminalIcon,
  "shell-stop": SquareTerminalIcon,
  read: FileTextIcon,
  edit: FilePenLineIcon,
  write: FilePlusIcon,
  delete: Trash2Icon,
  move: FolderInputIcon,
  list: FolderTreeIcon,
  search: SearchIcon,
  find: SearchIcon,
  "web-fetch": GlobeIcon,
  "web-search": GlobeIcon,
  code: CodeIcon,
  computer: MonitorCogIcon,
  agent: BotIcon,
  "agent-message": BotIcon,
  "agent-wait": BotIcon,
  agents: BotIcon,
  todo: ListChecksIcon,
  plan: ListChecksIcon,
  "plan-exit": ListChecksIcon,
  question: CircleHelpIcon,
  review: ScanSearchIcon,
  "tool-search": SearchIcon,
  skill: BookOpenIcon,
  mcp: PlugIcon,
  mode: ArrowLeftRightIcon,
  think: BrainIcon,
  image: ImageIcon,
  wait: ClockIcon,
  other: WrenchIcon,
} satisfies { readonly [Kind in ToolKind]: ComponentType<{ className?: string }> }

/** Mako's own tools by what they're about: an agents tool draws as the agent kinds do, the rest as what they act on. */
const MAKO_ICONS = {
  agents: BotIcon,
  "pull-request": GitPullRequestIcon,
  app: AppWindowIcon,
  worktree: FolderGit2Icon,
  recipe: ScrollTextIcon,
  history: HistoryIcon,
  media: ImageIcon,
  port: NetworkIcon,
  cloud: CloudIcon,
  other: PlugIcon,
} satisfies { readonly [Group in MakoToolGroup]: ComponentType<{ className?: string }> }

/**
 * Resolves a tool's glyph: a registered view's override first, then a Mako
 * tool's, then the kind's. Rendering it through a component (rather than picking a component
 * type at the call site) keeps the element type stable across renders.
 */
export function ToolGlyph({
  kind,
  override,
  mako,
  className,
}: {
  kind: ToolKind
  override?: ComponentType<{ className?: string }>
  /** For a tool of Mako's own server, what it's about (`makoToolGroup`). */
  mako?: MakoToolGroup
  className?: string
}) {
  return createElement(override ?? (mako ? MAKO_ICONS[mako] : ICONS[kind]), { className })
}

/** Glyphs a strip shows before an ellipsis says there are more; a count would read as lines changed beside "+3 −1". */
const STRIP_GLYPHS = 7

/**
 * A glyph for each kind in `kinds`, in the order they first came, each glyph once (a grep and a glob are both a
 * search), and past `STRIP_GLYPHS` an ellipsis: Console's picture of a stretch of work.
 */
export function ToolKindStrip({ kinds }: { kinds: readonly ToolKind[] }) {
  const icons = [...new Set(kinds.map((kind) => ICONS[kind]))]
  return (
    <span data-tool-kind-strip className="flex items-center gap-1">
      {icons.slice(0, STRIP_GLYPHS).map((icon, index) => createElement(icon, { key: icon.displayName ?? index, className: "size-3" }))}
      {icons.length > STRIP_GLYPHS ? <span>…</span> : null}
    </span>
  )
}

/* ------------------------------------------------------------------ */
/* diff rendering                                                      */
/* ------------------------------------------------------------------ */

/**
 * How many lines an opened Edit or Write draws at first, and how many each part of the rest holds once it's all asked
 * for. Every line is four elements, drawn in the commit that opens the row: a 5,000-line Write was 25,000 nodes in one
 * click. The first lines are what a reader opens the row to see; "Show all" brings the rest, a part at a time as each
 * nears the viewport (`RestOfLines`), so however long the file, a click draws a few hundred lines.
 */
const FIRST_LINES = 400
const PART_LINES = 200

/** Past this many characters a diff stays plain: a whole generated file isn't worth a worker's grammar run. */
const MAX_HIGHLIGHT = 100_000

/**
 * A diff's lines in its file's colours, in Console: every line, old and new, tokenized as one source in the highlight
 * worker, so a line reads in its language as it does in an editor. Undefined until the tokens land, and for a file
 * whose language isn't known; the plain lines stand meanwhile.
 */
function useDiffTokens(lines: readonly DiffLine[], language: string | undefined): CodeLines | undefined {
  const source = language ? lines.map((line) => line.text).join("\n") : ""
  const kept = language ? codeHighlights.get(source, language) : undefined
  const [result, setResult] = useState<{ source: string; lines: CodeLines }>()
  useEffect(() => {
    if (!language || kept || source.length > MAX_HIGHLIGHT) return
    let canceled = false
    void codeHighlights.want(source, language).then(
      (tokens) => { if (!canceled && tokens) setResult({ source, lines: tokens }) },
      () => { /* The plain lines stay readable when a grammar can't load. */ }
    )
    return () => { canceled = true }
  }, [source, language, kept])
  return kept ?? (result?.source === source ? result.lines : undefined)
}

function DiffLines({ lines, tokens, from = 0 }: { lines: readonly DiffLine[]; tokens?: CodeLines; from?: number }) {
  return lines.map((line, index) => (
    <div
      key={index}
      data-diff-line={line.kind}
      className={cn(
        "flex gap-2 px-2",
        line.kind === "add" && "bg-added/10 text-added",
        line.kind === "remove" && "bg-removed/10 text-removed",
        line.kind === "context" && "text-faint"
      )}
    >
      <span className="w-8 shrink-0 text-right text-label opacity-60 select-none">{line.oldLine ?? ""}</span>
      <span className="w-8 shrink-0 text-right text-label opacity-60 select-none">{line.newLine ?? ""}</span>
      <span className="w-2 shrink-0 opacity-60 select-none">
        {line.kind === "add" ? "+" : line.kind === "remove" ? "−" : " "}
      </span>
      <span data-diff-text className="whitespace-pre">
        {tokens?.[from + index]?.map((token, part) => <span key={part} style={{ color: token.color }}>{token.content}</span>) ?? (line.text || " ")}
      </span>
    </div>
  ))
}

/** A part of the lines past the first: room for them, at the height the first lines measured (a line never wraps), until it nears the viewport. */
function RestOfLines({ lines, lineHeight, tokens, from }: { lines: readonly DiffLine[]; lineHeight: number; tokens?: CodeLines; from: number }) {
  const { ref, visible } = useVisible()
  return (
    <div ref={ref} style={visible ? undefined : { height: lines.length * lineHeight }}>
      {visible ? <DiffLines lines={lines} tokens={tokens} from={from} /> : null}
    </div>
  )
}

/** A diff's lines; `path` names its file, whose language colours it in Console. */
function DiffBlock({ lines, path }: { lines: DiffLine[]; path?: string }) {
  const consoleLook = useContext(ChatStyleContext) === "console"
  const tokens = useDiffTokens(lines, consoleLook && path ? diffLanguage(path) : undefined)
  /** Once all are asked for: how tall a drawn line is, which the parts not yet drawn stand at. */
  const [lineHeight, showAll] = useState<number | null>(null)
  const rest = lines.length - FIRST_LINES
  const parts: DiffLine[][] = []
  if (lineHeight !== null) for (let from = FIRST_LINES; from < lines.length; from += PART_LINES) parts.push(lines.slice(from, from + PART_LINES))
  return (
    <div data-diff className="overflow-x-auto font-mono text-label leading-[1.6]">
      <DiffLines lines={rest > 0 ? lines.slice(0, FIRST_LINES) : lines} tokens={tokens} />
      {lineHeight !== null ? parts.map((part, index) => <RestOfLines key={index} lines={part} lineHeight={lineHeight} tokens={tokens} from={FIRST_LINES + index * PART_LINES} />) : null}
      {rest > 0 && lineHeight === null ? (
        <button
          type="button"
          onClick={(event) => showAll(event.currentTarget.previousElementSibling?.getBoundingClientRect().height ?? 18)}
          className="pressable sticky left-0 mt-1 flex items-center gap-1 px-2 py-0.5 font-sans text-label text-faint hover:text-foreground"
        >
          Show all {lines.length.toLocaleString()} lines
        </button>
      ) : null}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* built-in views                                                      */
/* ------------------------------------------------------------------ */

export function EditBody({ call }: ToolViewProps) {
  const edits = editsOf(call)
  if (edits.length === 0) return <Output text={call.result ?? ""} />
  return (
    <div className="space-y-2">
      {edits.map((edit, index) => (
        <div key={index}>
          <DiffBlock lines={editLines(edit.oldText, edit.newText)} />
        </div>
      ))}
    </div>
  )
}

export function WriteBody({ call }: ToolViewProps) {
  const content = writtenText(call) ?? ""
  return <DiffBlock lines={fileLines("", content)} />
}

/** The roster's entry for the agent this call started (`toolId`), as the live conversation lists it. */
function useCallAgent(callId: string): NativeAgent | undefined {
  const { liveId } = useTranscriptSource()
  const native = callEntryId(callId)
  return useAcpConversation(liveId, (conversation) => conversation?.nativeAgents?.agents.find((agent) => agent.toolId === native))
}

export function SubagentBody({ call }: ToolViewProps) {
  const agent = useCallAgent(call.id)
  const links = useBackgroundLinks()
  const work = backgroundWorkCode.use()
  const acts = links.acts.get(call.id)
  // A spawn Mako's routing turned away says why, calmly: its work goes to a Fin.
  if (links.refused.has(call.id)) return <p data-tool-refusal className="max-w-prose text-ui text-muted-foreground">{call.result}</p>
  const task =
    argAt(call.arguments, "task") ??
    argAt(call.arguments, "prompt") ??
    argAt(call.arguments, "message") ??
    agent?.detail
  const role =
    argAt(call.arguments, "subagent_type") ??
    argAt(call.arguments, "role") ??
    argAt(call.arguments, "agent") ??
    agent?.role
  // A harness whose call returns as the agent starts (Antigravity's) says how it stands and what it answered only in
  // the roster; a call that holds the agent's result says it itself.
  const result = subagentResultText(call.result) ?? (agent?.state.kind === "completed" ? agent.state.summary : undefined)
  const standing = (agent && rosterStanding(agent)) ?? subagentStanding(call)
  const stillRunning = standing === "working"
  const step = agent?.state.kind === "working" ? agent.state.activity : undefined

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2 text-label">
        {work ? <work.StandingLabel standing={standing} /> : null}
        {role ? <span className="text-faint">{role}</span> : null}
        {agent && opensTranscript(agent) ? (
          <button
            type="button"
            data-open-transcript
            onClick={() => openTranscript(agent)}
            className="pressable ml-auto shrink-0 px-1.5 py-0.5 text-label text-muted-foreground hover:bg-fill-hover hover:text-foreground"
          >
            Open transcript
          </button>
        ) : null}
      </div>
      {task ? (
        <div>
          <p className="pb-1 text-label text-faint">Assignment</p>
          <Prose text={task} />
        </div>
      ) : null}
      {result ? (
        <div className="pt-2">
          <p className="pb-1 text-label text-faint">
            {call.isError ? "Error" : call.isCutOff ? "Before it ended" : "Transcript and result"}
          </p>
          <Prose text={result} />
        </div>
      ) : stillRunning ? (
        <p data-agent-step className="text-ui text-faint">{step ? <Shimmer text={step} /> : "Working in the background…"}</p>
      ) : null}
      {acts && work ? <work.FoldedActs acts={acts} agent over={links.over} kit={workKit()} /> : null}
    </div>
  )
}

export function SkillBody({ call }: ToolViewProps) {
  const name =
    argAt(call.arguments, "skill") ?? argAt(call.arguments, "name") ?? "Skill"
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1.5 text-ui text-foreground/90">
        <BookOpenIcon className="size-3.5 text-faint" />
        <span className="font-medium">{name}</span>
      </div>
      {call.result ? (
        <Output text={call.result} dense isError={call.isError} />
      ) : call.pending ? (
        <p className="text-ui text-faint"><Shimmer text="Loading instructions…" /></p>
      ) : null}
      <Ending call={call} />
    </div>
  )
}

export function WaitBody({ call }: ToolViewProps) {
  const links = useBackgroundLinks()
  const execution = parseToolExecutionOutput(call.result)
  const output = execution?.output ?? normalizeToolOutput(call.result)
  return (
    <div className="space-y-2">
      {execution ? (
        <div className="flex items-center gap-2 text-label text-faint">
          <span className="size-1.5 rounded-full bg-positive" />
          <span>{execution.status}</span>
          {execution.duration ? <span>{execution.duration}</span> : null}
        </div>
      ) : null}
      {output ? (
        <Output text={output} dense isError={call.isError && !links.over.has(call.id)} />
      ) : call.pending ? (
        <p className="text-ui text-faint">Waiting for command…</p>
      ) : null}
      <Ending call={call} />
    </div>
  )
}

export function BashBody({ call }: ToolViewProps) {
  const links = useBackgroundLinks()
  const work = backgroundWorkCode.use()
  const dense = usePrefs((prefs) => prefs.denseTools)
  // A command that went on past its call opens onto its newest output and what later calls did to it (`CommandBody`).
  return work ? <work.CommandBody call={call} links={links} dense={dense} kit={workKit()} Foreground={ForegroundCommand} /> : <ForegroundCommand call={call} />
}

function ForegroundCommand({ call }: { call: ToolCall }) {
  const command = call.tool.command ?? ""
  // A shell a code-mode script ran (Codex's `exec`) reports through the
  // script's own header; the command's output is what follows it.
  const result = parseToolExecutionOutput(call.result)?.output ?? call.result
  // A command's output is what Compact tool calls (Settings › General) is for: the most common call there is.
  const dense = usePrefs((prefs) => prefs.denseTools)
  return (
    <div data-run className="space-y-1.5">
      <div data-run-command className="flex gap-2 font-mono text-label leading-[1.6] text-foreground/90">
        <span className="shrink-0 text-muted-foreground select-none">$</span>
        <span className="whitespace-pre-wrap">{command}</span>
      </div>
      {result ? (
        <Output text={result} dense={dense} isError={call.isError} running={call.pending} />
      ) : call.pending ? (
        <p className="text-ui"><Shimmer text="Running…" /></p>
      ) : !call.isCanceled && !call.isCutOff ? (
        <p className="text-ui text-faint">Completed with no text output.</p>
      ) : null}
      <Ending call={call} />
    </div>
  )
}

export function EditPreview({ before, after, path }: { before: string; after: string; path?: string }) {
  return <DiffBlock lines={editLines(before, after)} path={path} />
}

/** The grammar a file's diff is read in: the file table's language, else its extension, which the worker may know. */
function diffLanguage(path: string): string | undefined {
  const name = fileName(path)
  const dot = name.lastIndexOf(".")
  return fileLanguage(path) ?? (dot > 0 ? name.slice(dot + 1).toLowerCase() : undefined)
}

/**
 * A file as a row target: the name, then the folder it lives in, dimmer and
 * trimmed from the left so the nearest folders are the ones that stay. Inline
 * words, so they stay on the row's one line and truncate with the rest of it
 * (`ToolWords`); a box here would break that line in two, past the row.
 */
export function FileTarget({ path, note }: { path: string; note?: string }) {
  const folder = shortFolder(path)
  return (
    <span className="font-mono text-label">
      {fileName(path)}
      {folder ? <span className="opacity-60"> {folder}</span> : null}
      {note ? <span className="font-sans"> {note}</span> : null}
    </span>
  )
}

const HOME = /^\/(?:Users|home)\/[^/]+(?=\/|$)/
const FOLDER_DEPTH = 3

function shortFolder(path: string): string {
  const folder = fileDir(path).replace(HOME, "~")
  const parts = folder.split("/")
  return parts.length > FOLDER_DEPTH + 1 ? `…/${parts.slice(-FOLDER_DEPTH).join("/")}` : folder
}
