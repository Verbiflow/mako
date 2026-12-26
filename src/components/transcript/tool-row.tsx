import { useCopy } from "@/components/ui/use-copy"
import type { ToolIdentity } from "@mako/sessions/tool-identity"
import { memo, useContext, useEffect, useMemo, useState, type ComponentType, type ReactNode } from "react"
import { readPersonTokenProblem } from "@mako/host/contracts/github-person"
import { unrepairedRead } from "@mako/host/contracts/live-conversations"
import { useToolView, type ToolCall } from "@/extend/slots"
import {
  failedExitCode,
  toolOpens,
  bodyIsResult,
  formatToolArguments,
  hasToolArguments,
  toolArgumentLines,
  makoCallRefusal,
  personHold,
  personHoldWords,
  makoCallWords,
  namedByLabel,
  normalizeToolOutput,
  refusalLine,
  relativeTo,
  toolLabel,
  toolTarget,
} from "@/lib/tools"
import { makoToolGroup } from "@mako/sessions/tool-identity"
import { harnessLabel } from "@/lib/harness-label"
import { callEntryId } from "@/lib/entry-messages"
import { cn } from "@/lib/utils"
import { useAcpConversation } from "@/state/acp-state"
import { usePrefs } from "@/state/prefs"
import { liveVerb, QUIET_AFTER_MS, quietDuration } from "@/state/agent-activity"
import { useWorkspaceFocus } from "@/components/stage/workspace-focus-context"
import { HarnessIcon } from "@/components/ui/provider-icon"
import { Ticking } from "@/components/ui/ticking"
import { RunningStep, SaidList, StepList } from "./tool-steps"
import { callCaptions } from "@/lib/action-captions"
import { useRunningSteps } from "./use-running-steps"
import { BuildWaitWords } from "./build-wait"
import { useBuildWait } from "./use-build-wait"
import { HarnessContext, TurnRunningContext, useTranscriptSource } from "./source-context"
import { ToolDetails } from "./tool-details"
import { TranscriptAttachment } from "./attachment"
import { viewer } from "@/state/viewer"
import { personNow } from "@/state/screen-origin"
import { loadThreadEntry } from "@/state/thread-viewing"
import { loadLiveHistoryDetail } from "@/state/live-history"
import { CATCH_UP_STALLED, CATCHING_UP, readBeganAt, useRepairStalled, whenReadAgain } from "@/state/transcript-owner"
import { hostWords } from "@/lib/mend"
import {
  ChevronRightIcon,
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  FileTextIcon,
} from "lucide-react"
import { ToolGlyph } from "@/components/transcript/tool-views"
import { PersonTokenNotice } from "./person-token-notice"
import { useBackgroundLinks, type BackgroundLinks } from "@/lib/background-links"
import { workKit } from "./work-kit"
import { backgroundWorkCode } from "@/desk/pieces"
import { Shimmer } from "@/components/ui/shimmer"
import { formatDuration } from "@/lib/format"
import { ChatStyleContext } from "./chat-style"
import { WindowedLines } from "./windowed-output"
import { lineCount, WINDOW_LINES } from "./output-lines"

/**
 * One tool invocation, collapsed to a single line by default. The row is the
 * transcript's rhythm section — it has to stay quiet at a glance and be
 * complete when opened. Every harness and kind draws the same line: glyph,
 * then its words in one face and size, then whatever is still true about the
 * call at the far end. While the call runs, its words say so (`ToolWords`),
 * and the same row is the running step and, once it returns, the settled
 * one: nothing is swapped when a call finishes.
 */
export const ToolRow = memo(function ToolRow({ call }: { call: ToolCall }) {
  const [open, setOpen] = useState(false)
  const [readError, setReadError] = useState<string | null>(null)
  const [readAttempt, setReadAttempt] = useState(0)
  const dense = usePrefs((prefs) => prefs.denseTools)
  const source = useTranscriptSource()
  const view = useToolView(call)
  const links = useBackgroundLinks()
  const consoleLook = useContext(ChatStyleContext) === "console"
  const state = toolState(call, links)

  const openPath = view?.openPath?.(call)
  // A pull request a Mako tool opened, read or reported opens from its row, as a file a call touched does.
  const link = makoCallWords(call)?.link
  const Body = view?.body
  const server = toolServer(call.tool)
  // A page carries the head of each tool output; the rest is read when the
  // row opens, and the head stays on screen until it lands.
  const rest = open ? call.rest : undefined
  const threadPath = source.threadPath
  const liveId = source.liveId
  // A pull request tool's refusal of the person's own GitHub token is drawn as its notice, open, with both ways on.
  const tokenProblem = useMemo(() => (call.isError ? readPersonTokenProblem(call.result) : undefined), [call.isError, call.result])
  useEffect(() => {
    if (!rest) return
    let active = true
    let unwatch = () => {}
    const read = "live" in rest && liveId
      ? loadLiveHistoryDetail(liveId, rest.live.token, rest.live.at)
      : "entry" in rest && threadPath ? loadThreadEntry(threadPath, rest.entry)
      : Promise.reject(new Error("The source of this output is unavailable."))
    // The count the read began at, which may be one already out that this row joined.
    const askedAt = readBeganAt(liveId, read)
    void read.then(() => { if (active) setReadError(null) }, error => {
      if (!active) return
      const message = hostWords(error)
      // Refused while the host couldn't confirm the conversation: read again once it says it can (`readAgain`).
      const waits = unrepairedRead(message)
      setReadError(waits ? CATCHING_UP : message)
      if (waits) unwatch = whenReadAgain(liveId, askedAt, () => setReadAttempt(value => value + 1))
    })
    return () => {
      active = false
      unwatch()
    }
  }, [rest, threadPath, liveId, readAttempt])

  // A row opens only onto what its line can't say (`toolOpens`), or onto a body a view gives it.
  const opens = Boolean(Body) || toolOpens(call)
  // A diff is what an edit did; in Console it's the whole body, never the call's input or its "Applied" line under it.
  const diff = call.details?.some((detail) => detail.type === "diff")
  const line = (
    <>
      <LeadSlot open={open} opens={opens} glyph={<CallGlyph call={call} icon={view?.icon} />} />
      <ToolWords call={call} />
      <span className="flex-1" />
      {server ? <span className="shrink-0 text-label text-faint/70">{server}</span> : null}
      <CallEnd call={call} />
      {consoleLook ? <CallTook call={call} /> : null}
    </>
  )
  return (
    <div data-transcript-tool={call.id} data-tool-state={state}>
      <div className="group/row -mx-1.5 flex min-w-0 items-center transition-colors duration-100 hover:bg-fill-hover">
        {opens ? (
          <button
            type="button"
            aria-expanded={open}
            data-open={open || undefined}
            data-pending={call.pending || undefined}
            onClick={() => setOpen((value) => !value)}
            className="pressable flex h-7 min-w-0 flex-1 items-center gap-2 px-1.5 text-left text-ui"
          >
            {line}
          </button>
        ) : (
          // Nothing to open: the row is its words, and a file or a page it names opens from its end.
          <div data-tool-plain data-pending={call.pending || undefined} className="flex h-7 min-w-0 flex-1 items-center gap-2 px-1.5 text-ui">
            {line}
          </div>
        )}
        {openPath ? (
          <button
            type="button"
            title={`Open ${openPath}`}
            aria-label={`Open ${openPath}`}
            onClick={() =>
              void viewer.open(
                personNow(),
                openPath,
                undefined,
                source.threadPath,
                source.liveId
              )
            }
            className="pressable mr-1 p-1 text-faint opacity-0 transition-opacity duration-100 group-hover/row:opacity-100 hover:text-foreground focus:opacity-100"
          >
            <FileTextIcon className="size-3" />
          </button>
        ) : link ? (
          <a
            href={link}
            target="_blank"
            rel="noreferrer noopener"
            title={`Open ${link}`}
            aria-label={`Open ${link}`}
            className="pressable mr-1 p-1 text-faint opacity-0 transition-opacity duration-100 group-hover/row:opacity-100 hover:text-foreground focus:opacity-100"
          >
            <ExternalLinkIcon className="size-3" />
          </a>
        ) : null}
      </div>

      {tokenProblem ? <PersonTokenNotice problem={tokenProblem} /> : null}
      {open && opens ? (
        <div data-tool-body className="ml-1.75 space-y-2 border-l border-hairline py-1.5 pl-3.75">
          {!rest && call.details?.length ? <ToolDetails details={call.details} /> : null}
          {!rest && (Body && !diff ? (
            <Body call={call} expanded />
          ) : consoleLook && diff && !call.isError ? null : (
            <DefaultBody call={call} dense={dense} />
          ))}
          {!rest && call.attachments?.length ? (
            <div className="space-y-2">
              {call.attachments.map((attachment, index) => (
                <TranscriptAttachment
                  key={attachment.id ?? index}
                  attachment={attachment}
                />
              ))}
            </div>
          ) : null}
          {consoleLook && state === "failed" && !rest ? <FailedFoot call={call} /> : null}
          {rest ? (
            <p className="text-label">
              {readError === CATCHING_UP ? <RestWaits retry={() => { setReadError(null); setReadAttempt(value => value + 1) }} />
                : readError ? <><span role="alert">{readError}</span>{" "}<button type="button" className="pressable underline" onClick={() => { setReadError(null); setReadAttempt(value => value + 1) }}>Try again</button></>
                : <Shimmer text={`Reading the rest of this output${rest.length ? ` · ${rest.length.toLocaleString()} characters` : ""}`} />}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  )
})

/**
 * The rest of an output that waits for the account's list (`CATCHING_UP`): said with nothing to press, or, once the
 * host's read of the list stalled (`repairStalled`), with the action that reads it again. Apart from the row, so only a
 * row that waits follows the repair.
 */
function RestWaits({ retry }: { retry: () => void }) {
  if (!useRepairStalled()) return <span role="status">{CATCHING_UP}</span>
  return <><span role="alert">{CATCH_UP_STALLED}</span>{" "}<button type="button" className="pressable underline" onClick={retry}>Try again</button></>
}

/** Console's fact at the end of a row's leader: how long a finished call took ("2s", "1m 4s"). */
function CallTook({ call }: { call: ToolCall }) {
  if (call.pending || call.startedAt === undefined || call.endedAt === undefined || call.endedAt < call.startedAt) return null
  return <span data-tool-took className="shrink-0 tabular">{formatDuration(call.endedAt - call.startedAt)}</span>
}

/** Console's last line under a failed call, inside its frame: that it failed, its exit code and how long it ran. */
export function FailedFoot({ call }: { call: ToolCall }) {
  const exit = failedExitCode(call, useContext(HarnessContext))
  const took = call.startedAt !== undefined && call.endedAt !== undefined && call.endedAt >= call.startedAt ? formatDuration(call.endedAt - call.startedAt) : undefined
  return (
    <p data-tool-failed>
      <span aria-hidden>✗ </span>Failed{exit === undefined ? null : ` · exit ${exit}`}{took ? <span data-tool-failed-took>{` · ${took}`}</span> : null}
    </p>
  )
}

/** The server an MCP call came from, at the row's end; Mako's own tools speak as Mako, so theirs isn't named. */
function toolServer(tool: ToolIdentity): string | undefined {
  if (tool.kind === "mcp" && tool.server === "mako") return undefined
  return tool.kind === "mcp" || tool.kind === "computer" ? tool.server : undefined
}

/**
 * What a call is and what it acts on, as its row says it: its label and
 * target, or while it runs, its verb and target ("Running npm test") under
 * one sweep of light. That sweep is the only running signal a call has: no
 * spinner in place of its glyph, no mark at the end of its row. A command is
 * its own words, so its row is the command alone ("npm test", not "Shell npm
 * test"), and an agent is what it was asked to do, its harness's mark in
 * front saying it is an agent (running, "Map every protected route" sweeps
 * with no verb). Every part is in the row's one face and size; code reads in full,
 * in the code face, when the row opens. A path inside the conversation's
 * folder reads from there. A call that has run a minute says for how long
 * ("for 4m"), counted in minutes, so it rarely repaints. When the call
 * finishes, the same place holds its settled words. Only a call of a running
 * turn runs (`TurnRunningContext`): a finished record's call that never
 * returned keeps its settled words.
 */
export function ToolWords({ call }: { call: ToolCall }) {
  const view = useToolView(call)
  const turnRunning = useContext(TurnRunningContext)
  const cwd = useTranscriptCwd()
  const running = call.pending && turnRunning
  const steps = useRunningSteps(call)
  const buildWait = useBuildWait(call)
  const links = useBackgroundLinks()
  const work = backgroundWorkCode.use()
  // A read, input or stop of earlier work is named by that work: its command, never the handle it was named by.
  const acting = links.names.get(call.id)
  const stopped = stoppedByAct(links, call)
  // Mako's own tools say what they did in their own words, the whole phrase in one face.
  const mako = makoCallWords(call, harnessLabel)
  if (mako && running)
    return (
      <>
        <Shimmer className="min-w-0 truncate">{mako.running}</Shimmer>
        {call.startedAt !== undefined ? <RunningFor since={call.startedAt} /> : null}
      </>
    )
  // A refusal is the tool's answer that it didn't act, and why: one calm line, never a failure's red.
  const refused = mako && makoCallRefusal(call)
  if (mako && refused)
    return (
      <span data-tool-refused className="min-w-0 truncate text-muted-foreground">
        {`Didn't ${mako.label.charAt(0).toLowerCase()}${mako.label.slice(1)}`}
        <span className="text-faint">{` · ${refusalLine(refused)}`}</span>
      </span>
    )
  if (mako) return <span className={cn("min-w-0 truncate", call.isError ? "text-negative" : "text-muted-foreground")}>{call.isError ? mako.label : mako.done}</span>
  // A native spawn Mako's routing turned away: it didn't fail, its work goes to a Fin.
  if (work && links.refused.has(call.id)) return <work.RefusedSpawn call={call} />
  // A list of every background task or agent says what it did: a bare noun reads as a heading.
  const listed = links.lists.get(call.id)
  if (work && listed) return <work.ListWords call={call} on={listed} running={running} kit={workKit()} />
  const command = call.tool.kind === "shell"
  const summary = acting ? acting : view?.summary ? view.summary(call) : command ? toolTarget(call.tool) : relativeTo(cwd, toolTarget(call.tool))
  // A command and an agent are named by what they do; the label would only repeat the glyph.
  const named = Boolean(summary) && (command || call.tool.kind === "agent")
  const label = named ? undefined : toolLabel(call.tool)
  // One line of words with plain spaces between its parts, truncated as one, so every row's words sit alike.
  if (running)
    return (
      <>
        <Shimmer className="min-w-0 truncate">
          {buildWait ? "Waiting to run " : named && !command ? null : `${liveVerb(call.tool.kind)} `}
          {namedByLabel(call.tool) ? `${toolLabel(call.tool)} ` : null}
          {summary}
        </Shimmer>
        {steps ? <RunningStep steps={steps} /> : null}
        {buildWait ? <BuildWaitWords wait={buildWait} /> : null}
        {call.startedAt !== undefined ? <RunningFor since={call.startedAt} /> : null}
      </>
    )
  // The person pausing or stopping the computer is their decision, never a failure's red (`personHold`).
  const tone = call.isError && !stopped && !links.over.has(call.id) && !personHold(call) ? "text-negative" : "text-muted-foreground"
  // A program's last caption (`say`) is its line once its live steps are gone: what it said it did last.
  const said = callCaptions(call).at(-1)
  return (
    <span className={cn("min-w-0 truncate", tone)}>
      {label}
      {label && summary ? " " : null}
      {summary ? <span className={label ? "text-faint" : undefined}>{summary}</span> : null}
      {said ? <span className="text-faint" data-tool-said>{` · ${said}`}</span> : null}
    </span>
  )
}

/** "for 4m" after work that has run a minute or more; nothing before that. */
export function RunningFor({ since }: { since: number }) {
  return <Ticking words={(now) => (now - since >= QUIET_AFTER_MS ? `for ${quietDuration(now - since)}` : "")} className="shrink-0 text-faint empty:hidden" />
}

/** A command a later call stopped: its harness may report its call failed, but it ended as it was asked to. */
function stoppedByAct(links: BackgroundLinks, call: ToolCall): boolean {
  return links.acts.get(call.id)?.some((each) => each.act === "stop" && !each.call.isError) ?? false
}

/**
 * The row's end: where the work it started stands once it runs on past its call, the same for an agent and a command
 * whatever the harness (`CallEnd`), else how the call ended when that was other than well.
 */
function CallEnd({ call }: { call: ToolCall }) {
  const links = useBackgroundLinks()
  const work = backgroundWorkCode.use()
  return work ? <work.CallEnd call={call} links={links} kit={workKit()} /> : <Status call={call} />
}

/** The folder the conversation runs in: a live conversation's own, else the one the workspace shows. */
function useTranscriptCwd(): string | undefined {
  const { liveId } = useTranscriptSource()
  const live = useAcpConversation(liveId, (conversation) => (conversation?.kind === "live" ? conversation.session.cwd : undefined))
  const focus = useWorkspaceFocus()
  return live ?? focus.cwd
}

/**
 * The row's first column: what the row is, as a glyph; where the row opens,
 * a chevron takes its place under the pointer and while it is open. One
 * fixed square crossfaded in CSS, so the row never shifts and nothing
 * re-renders. The row's hover surface carries `group/row`.
 */
export function LeadSlot({ glyph, open = false, opens = true }: { glyph: ReactNode; open?: boolean; opens?: boolean }) {
  const layer = "absolute inset-0 m-auto flex size-3.5 items-center justify-center [transition:opacity_150ms_var(--ease-out),transform_150ms_var(--ease-out)]"
  return (
    <span data-lead className="relative size-3.5 shrink-0">
      <span className={cn(layer, opens && (open ? "opacity-0" : "group-hover/row:opacity-0"))}>{glyph}</span>
      {opens ? (
        <ChevronRightIcon aria-hidden className={cn(layer, "text-faint", open ? "rotate-90 opacity-100" : "opacity-0 group-hover/row:opacity-100")} />
      ) : null}
    </span>
  )
}

/**
 * A call's glyph: its kind's, brighter while it runs. An agent's is the mark
 * of the harness that runs it (`AgentMark`). The running state itself is the
 * sweep over the words.
 */
export function CallGlyph({ call, icon }: { call: ToolCall; icon?: ComponentType<{ className?: string }> }) {
  const links = useBackgroundLinks()
  const state = toolState(call, links)
  const tone = state === "failed" ? "text-negative" : call.pending ? "text-foreground/80" : "text-faint"
  if (call.tool.kind === "agent" && !icon) return <AgentMark callId={call.id} className={cn("size-3.5", tone)} />
  const mako = call.tool.server === "mako" && call.tool.tool ? makoToolGroup(call.tool.tool) : undefined
  return <ToolGlyph kind={call.tool.kind} override={icon} mako={mako} className={cn("size-3.5", tone)} />
}

/**
 * How a call stands, as its glyph's tone says it and the console style's gutter mark (`data-tool-state`): an error is
 * a failure only when nothing made it a calm end (a refusal, the person's hold, a stop asked for, work handed on).
 */
function toolState(call: ToolCall, links: BackgroundLinks): "running" | "failed" | "done" {
  if (call.isError && !makoCallRefusal(call) && !personHold(call) && !links.refused.has(call.id) && !stoppedByAct(links, call) && !links.over.has(call.id)) return "failed"
  return call.pending ? "running" : "done"
}

/**
 * The mark of the harness that runs an agent: the one named (`harness`), else
 * the roster's word for the agent call `callId` started, else the harness
 * answering in the transcript around it. An agent another harness runs shows
 * that harness. With none known, the agent glyph.
 */
export function AgentMark({ callId, harness, className }: { callId?: string; harness?: string; className?: string }) {
  const { liveId } = useTranscriptSource()
  const answering = useContext(HarnessContext)
  const listed = useAcpConversation(liveId, (conversation) => {
    if (harness || !callId) return undefined
    const native = callEntryId(callId)
    return conversation?.nativeAgents?.agents.find((agent) => agent.toolId === native)?.provider
  })
  const runs = harness ?? listed ?? answering
  return runs ? <HarnessIcon harness={runs} className={className} /> : <ToolGlyph kind="agent" className={className} />
}

/** How the call ended, in words, when it ended other than well ("failed · exit 2"); a running call says so in its words (`ToolWords`). */
export function Status({ call }: { call: ToolCall }) {
  const harness = useContext(HarnessContext)
  if (call.pending) return null
  const exit = failedExitCode(call, harness)
  if (makoCallRefusal(call)) return null
  const held = personHold(call)
  if (held) return <span data-person-hold={held} className="shrink-0 text-label text-faint">{personHoldWords(held).toLowerCase()}</span>
  if (call.isError) return <span className="shrink-0 text-label text-negative">{exit === undefined ? "failed" : `failed · exit ${exit}`}</span>
  if (call.isCutOff) return <span className="shrink-0 text-label text-faint">{call.isCanceled ? "stopped" : "cut off"}</span>
  if (call.isCanceled) return <span className="shrink-0 text-label text-faint">canceled</span>
  if (exit !== undefined) return <span className="shrink-0 text-label text-faint">exit {exit}</span>
  return null
}

/**
 * How a call that never finished ended, said after whatever it had
 * produced: stopped with its turn, cut off when its process went, or
 * canceled by its harness.
 */
export function Ending({ call }: { call: ToolCall }) {
  const ended = call.isCutOff
    ? call.isCanceled ? "Stopped before it finished." : "Cut off before it finished."
    : call.isCanceled ? "Canceled." : undefined
  return ended ? <p className="text-ui text-faint">{ended}</p> : null
}

function DefaultBody({ call, dense }: { call: ToolCall; dense: boolean }) {
  const steps = useRunningSteps(call)
  const links = useBackgroundLinks()
  const consoleLook = useContext(ChatStyleContext) === "console"
  // A refusal opens onto its reasons in words: what was asked is its row's, and its JSON says nothing more.
  const refused = makoCallRefusal(call)
  if (refused) return <p data-tool-refusal className="max-w-prose text-ui text-muted-foreground">{refused}</p>
  // A search, a listing or a page says what was asked in its row: its body is what came back.
  const args = hasToolArguments(call.arguments) && !bodyIsResult(call.tool.kind)
  const input = args ? formatToolArguments(call.arguments) : ""

  const said = steps ? [] : callCaptions(call)
  return (
    <div className="space-y-2">
      {said.length ? <SaidList said={said} /> : null}
      {args && consoleLook ? (
        <CopyableBlock label="input" text={input}>
          <ArgumentLines call={call} />
        </CopyableBlock>
      ) : args ? (
        <CopyableBlock label="input" text={input}>
          <pre className="bg-raised px-2 py-1.5 font-mono text-label leading-relaxed break-words whitespace-pre-wrap text-muted-foreground">
            {input}
          </pre>
        </CopyableBlock>
      ) : null}
      {call.result ? (
        <Output text={call.result} dense={dense} isError={call.isError && !links.over.has(call.id) && !personHold(call)} running={call.pending} />
      ) : steps ? (
        <StepList steps={steps} />
      ) : call.pending ? (
        <p className="text-ui"><Shimmer text="Waiting for result…" /></p>
      ) : !call.isCanceled && !call.isCutOff && !call.attachments?.length && !call.details?.length ? (
        <p className="text-ui text-faint">Completed with no text output.</p>
      ) : null}
      <Ending call={call} />
    </div>
  )
}

/** Console's input: each argument on its own line, its name then its value, never the JSON they came in. */
function ArgumentLines({ call }: { call: ToolCall }) {
  return (
    <dl data-tool-args>
      {toolArgumentLines(call.arguments).map(([name, value]) => (
        <div key={name} data-tool-arg>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
}

const CLAMP = 12_000

function showLastLine(block: HTMLPreElement | null) {
  if (block) block.scrollTop = block.scrollHeight
}

/** A call's output, its first `CLAMP` characters until asked for all; while `running`, its newest. */
export function Output({
  text,
  dense,
  isError,
  running,
}: {
  text: string
  dense?: boolean
  isError?: boolean
  running?: boolean
}) {
  const [view, setView] = useState<"start" | "end" | "full">("start")
  const consoleLook = useContext(ChatStyleContext) === "console"
  // Streamed output is plain text, and a running command's can grow without end.
  const normalized = running ? text : normalizeToolOutput(text)
  const long = normalized.length > CLAMP
  const clipped = view !== "full" && long
  const end = running || view === "end"
  const shown = !clipped ? normalized : end ? `…\n${normalized.slice(-CLAMP).replace(/^[\uDC00-\uDFFF]/, "")}` : `${normalized.slice(0, CLAMP).replace(/[\uD800-\uDBFF]$/, "")}\n…`
  // Shown whole, a huge output draws only the lines near its view; a clipped or running one is never that long.
  const lines = useMemo(() => (clipped || running ? 0 : lineCount(shown)), [clipped, running, shown])
  const className = cn(
    "font-mono text-label leading-[1.6] break-words whitespace-pre-wrap",
    dense ? "max-h-40 overflow-y-auto" : "max-h-[26rem] overflow-y-auto",
    // Console frames a failed call in red instead: its output reads in the text's own colour.
    isError ? (consoleLook ? "text-foreground" : "text-negative/90") : "text-muted-foreground"
  )

  return (
    <CopyableBlock label="output" text={normalized}>
      {lines > WINDOW_LINES ? (
        <WindowedLines key="full" text={shown} rows={consoleLook} className={className} label={`Output, ${lines.toLocaleString()} lines`} />
      ) : (
        <pre key={clipped ? (end ? "end" : "start") : "full"} ref={end && clipped && !running ? showLastLine : undefined} className={className}>
          {consoleLook ? <TreeRows text={shown} /> : shown}
        </pre>
      )}
      {long ? (
        <div className="mt-1 flex flex-wrap gap-x-3 text-label text-muted-foreground">
          {!running && clipped ? (
            <button type="button" onClick={() => setView(end ? "start" : "end")} className="hover:underline">
              {end ? "Show start" : "Show end"}
            </button>
          ) : null}
          <button type="button" onClick={() => setView(clipped ? "full" : "start")} className="hover:underline">
            {clipped ? `Show all ${normalized.length.toLocaleString()} characters` : "Show less"}
          </button>
        </div>
      ) : null}
    </CopyableBlock>
  )
}

/** Console's output: one row per line, hung on the call's tree (├─, └─ on the last), a long line wrapping under itself. */
function TreeRows({ text }: { text: string }) {
  const lines = text.replace(/\n$/, "").split("\n")
  return lines.map((line, index) => (
    <span key={index} data-tree-row>
      {line || " "}
    </span>
  ))
}

/**
 * A block whose contents can leave. The copy affordance appears on hover in
 * the block's own corner — input and output each copy independently, whole
 * and unclipped, because "copy the answer" and "copy the command that
 * produced it" are different needs.
 */
function CopyableBlock({
  label,
  text,
  children,
}: {
  label: string
  text: string
  children: React.ReactNode
}) {
  const { copied, copy } = useCopy(text)
  return (
    <div className="group/copyblock relative">
      {children}
      <button
        type="button"
        aria-label={`Copy ${label}`}
        onClick={() => {
          void copy()
        }}
        className={cn(
          "pressable absolute top-1 right-1 bg-raised p-1 backdrop-blur-sm",
          "text-faint transition-opacity duration-100 hover:text-foreground",
          copied
            ? "opacity-100"
            : "opacity-0 group-hover/copyblock:opacity-100 focus-visible:opacity-100"
        )}
      >
        {copied ? (
          <CheckIcon className="size-3" />
        ) : (
          <CopyIcon className="size-3" />
        )}
      </button>
    </div>
  )
}
