import { useRef, useState } from "react"
import { toast } from "sonner"
import { Undo2Icon } from "lucide-react"
import { cn } from "@/lib/utils"
import { REWIND_POINT_GONE, type RewindWriter } from "@mako/host/contracts/workspace-snapshots"
import { AnchoredPopover, AnchoredTitle } from "@/components/ui/anchored"
import { acp, useAcp } from "@/state/acp"
import { requestOf } from "@/state/acp-state"
import { scopedLiveAcp, useConversationScope } from "@/state/conversation-scope"
import { useThreadTitleLookup } from "@/state/thread-titles"
import type { RewindPreview } from "@/lib/types"
import { useViewOnly } from "./view-only"

type PreviewState =
  | { kind: "loading" }
  | {
      kind: "ready"
      sourceId: string
      preview: RewindPreview
      operationId: string
    }
  | { kind: "error"; message: string }
  /** Its saved files were removed: nothing to try again. */
  | { kind: "gone" }

function failed(message: string): PreviewState {
  return message.includes(REWIND_POINT_GONE) ? { kind: "gone" } : { kind: "error", message }
}

export function RewindButton({
  requestId,
  position = "after",
  iconOnly = false,
}: {
  requestId: string
  position?: "before" | "after"
  /** The glyph alone, its name in its tooltip, as a prompt's actions are. */
  iconOnly?: boolean
}) {
  const scope = useConversationScope()
  const viewOnly = useViewOnly()
  const snapshots = useAcp((state) => requestOf(scopedLiveAcp(state, scope), requestId)?.snapshots)
  const thread = useAcp((state) => scopedLiveAcp(state, scope)?.threadId)
  const [open, setOpen] = useState(false)
  const [state, setState] = useState<PreviewState>({ kind: "loading" })
  const [busy, setBusy] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  if (!snapshots || viewOnly) return null
  const boundary = snapshots[position]
  const pointLabel =
    position === "before" ? "before this prompt" : "after this answer"
  // A checkpoint that couldn't be taken, or is gone, still opens, to say why; one being written can't yet.
  const refused = boundary?.kind === "unavailable" ? boundary.reason
    : state.kind === "gone" ? `The files saved ${pointLabel} are gone. Mako keeps the newest ones within its storage limit and removes the oldest.` : undefined
  async function load() {
    setState({ kind: "loading" })
    try {
      const result = await acp.previewRewind(requestId, position)
      setState({ kind: "ready", ...result, operationId: crypto.randomUUID() })
    } catch (error) {
      setState(failed(error instanceof Error ? error.message : String(error)))
    }
  }
  async function restore() {
    if (state.kind !== "ready" || busy) return
    setBusy(true)
    try {
      await acp.rewind(state.sourceId, {
        id: state.operationId,
        requestId,
        position,
        expectedId: state.preview.current.id,
      })
      setOpen(false)
      const kept = state.preview.keptAsIs
      if (kept?.length) toast(keptAsIsWords(kept, true))
    } catch (error) {
      setState(failed(error instanceof Error ? error.message : String(error)))
    } finally {
      setBusy(false)
    }
  }
  async function recover() {
    setBusy(true)
    try {
      await acp.recoverRewinds()
      await load()
    } catch (error) {
      setState(failed(error instanceof Error ? error.message : String(error)))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <button
        ref={button}
        type="button"
        data-transcript-action="rewind"
        disabled={!boundary}
        aria-disabled={boundary?.kind !== "ready"}
        title={
          boundary?.kind === "ready"
            ? `Review files before rewinding ${pointLabel}`
            : refused
              ? "Why this can't be rewound"
              : "The workspace checkpoint is still being saved"
        }
        aria-label={iconOnly ? "Rewind" : undefined}
        className={cn(
          "pressable flex items-center hover:text-foreground disabled:opacity-40 aria-disabled:opacity-40 aria-disabled:hover:opacity-70",
          iconOnly ? "size-7 justify-center hover:bg-fill-hover" : "gap-1 px-1"
        )}
        onClick={() => {
          setOpen(true)
          if (!refused) void load()
        }}
      >
        <Undo2Icon className={iconOnly ? "size-3.5" : "size-3"} />
        {iconOnly ? null : " Rewind"}
      </button>
      <AnchoredPopover
        open={open}
        onOpenChange={(next) => {
          if (!busy) setOpen(next)
        }}
        anchor={button}
        className="w-[min(32rem,calc(100vw-24px))] space-y-4 overflow-y-auto p-4"
        data-rewind=""
      >
        <AnchoredTitle>
          {refused ? "No rewind for this answer" : `Rewind ${pointLabel}`}
        </AnchoredTitle>
        {refused !== undefined && (
          <div className="space-y-3 text-ui">
            <p>{refused}</p>
            <p className="text-muted-foreground">
              {state.kind === "gone" ? "" : `Rewind needs the workspace saved ${pointLabel}. `}
              Mako still records who changed each line, so Changes and file
              links work as usual.
            </p>
          </div>
        )}
        {!refused && state.kind === "loading" && (
          // Room for the preview while it's read: placed once, the popover grows into it, not past the window.
          <p className="min-h-48 text-ui text-muted-foreground">
            Checking the current workspace…
          </p>
        )}
        {!refused && state.kind === "error" && (
          <div className="space-y-3 text-ui">
            <p role="alert" className="text-destructive">
              {state.message}
            </p>
            <div className="flex gap-3">
              <button
                type="button"
                disabled={busy}
                className="pressable hover:underline"
                onClick={() => void load()}
              >
                Refresh preview
              </button>
              <button
                type="button"
                disabled={busy}
                className="pressable hover:underline"
                onClick={() => void recover()}
              >
                Recover unfinished rewind
              </button>
            </div>
          </div>
        )}
        {!refused && state.kind === "ready" && (
          <div className="space-y-3 text-ui">
            <p>
              Restore {state.preview.changedFileCount}{" "}
              {state.preview.changedFileCount === 1 ? "file" : "files"} across
              this workspace to the state saved {pointLabel}.{" "}
              {state.preview.stagingChanged
                ? "Staged changes will also be restored."
                : "Staged changes already match."}
            </p>
            <p className="text-code font-mono break-all text-muted-foreground">
              {state.preview.target.scope}
            </p>
            <OthersWarning preview={state.preview} thread={thread} />
            <KeptAsIs files={state.preview.keptAsIs} />
            {!!state.preview.changedFiles.length && (
              <ul className="text-code max-h-48 overflow-auto bg-raised p-3 font-mono">
                {state.preview.changedFiles.map((path) => (
                  <li key={path} className="flex items-baseline gap-3">
                    <span className="min-w-0 flex-1 break-all">{path}</span>
                    <WritersLabel
                      writers={state.preview.writers?.[path]}
                      thread={thread}
                    />
                  </li>
                ))}
                {state.preview.changedFileCount >
                  state.preview.changedFiles.length && (
                  <li className="mt-2 text-muted-foreground">
                    {state.preview.changedFileCount -
                      state.preview.changedFiles.length}{" "}
                    more files
                  </li>
                )}
              </ul>
            )}
            <p className="text-muted-foreground">
              {state.preview.writers
                ? "Every change made since this checkpoint will be replaced."
                : "Changes made after this checkpoint, including your edits and other agents' edits, will be replaced."}{" "}
              A new idle conversation will open {pointLabel}. The original
              conversation stays available.
            </p>
            <p className="text-muted-foreground">
              Ignored files stay in place. Git commits and your branch stay
              where they are.
            </p>
          </div>
        )}
        <div className="flex justify-end gap-2 text-ui">
          <button
            type="button"
            disabled={busy}
            className="pressable px-3 py-1.5 hover:bg-foreground/5"
            onClick={() => setOpen(false)}
          >
            {refused ? "Close" : "Cancel"}
          </button>
          {!refused && <button
            type="button"
            disabled={state.kind !== "ready" || busy}
            className="pressable bg-foreground px-3 py-1.5 text-background disabled:opacity-40"
            onClick={() => void restore()}
          >
            {busy ? "Restoring…" : "Restore files and rewind"}
          </button>}
        </div>
      </AnchoredPopover>
    </>
  )
}

/**
 * The files a rewind leaves alone: being rewritten as its checkpoint was taken, so the checkpoint couldn't read them.
 * "2 files were being rewritten when this checkpoint was taken, so they were left as they are: a, b"
 */
function keptAsIsWords(files: readonly string[], done: boolean): string {
  const shown = files.slice(0, 5).join(", ")
  const more = files.length > 5 ? ` and ${files.length - 5} more` : ""
  const one = files.length === 1
  const left = done ? (one ? "it was left as it is" : "they were left as they are") : (one ? "the rewind leaves it as it is" : "the rewind leaves them as they are")
  return `${one ? "1 file was" : `${files.length} files were`} being rewritten when this checkpoint was taken, so ${left}: ${shown}${more}`
}

function KeptAsIs({ files }: { files: readonly string[] | undefined }) {
  if (!files?.length) return null
  return (
    <p data-rewind-kept className="text-muted-foreground break-words">
      {keptAsIsWords(files, false)}
    </p>
  )
}

/** Whether a writer is someone other than this Thread, for sure or maybe. */
function other(writer: RewindWriter, thread: string | undefined): boolean {
  return writer.kind !== "thread" || writer.thread !== thread
}

/**
 * Said above the files when some of them hold work that isn't this Thread's:
 * a whole-workspace rewind takes that back too. Another turn running in the
 * checkout alongside this one says so even before the journal names a file.
 */
function OthersWarning({ preview, thread }: { preview: RewindPreview; thread: string | undefined }) {
  const files = preview.changedFiles.filter((path) => preview.writers?.[path]?.some((writer) => other(writer, thread))).length
  const shared = Boolean(preview.target.shared?.length || preview.current.shared?.length)
  if (!files && !shared) return null
  const more = preview.changedFileCount > preview.changedFiles.length
  return (
    <p role="note" className="text-caution">
      {files
        ? `${files}${more ? " or more" : ""} of these ${files === 1 ? "file has" : "files have"} changes by you or another thread since this checkpoint. Rewinding replaces them too.`
        : "Another thread worked in this checkout during this turn. Rewinding replaces its changes too."}
    </p>
  )
}

/** Who changed one file since the checkpoint, in a few words. */
function WritersLabel({ writers, thread }: { writers: RewindWriter[] | undefined; thread: string | undefined }) {
  const titleOf = useThreadTitleLookup()
  if (!writers?.length) return null
  const words = writers.map((writer) => {
    if (writer.kind === "person") return "You"
    if (writer.kind === "unknown") return "Unknown"
    const name = writer.thread === thread ? "This thread" : (titleOf(writer.thread) ?? "Another thread")
    return writer.sure ? name : `${name}?`
  })
  const others = writers.some((writer) => other(writer, thread))
  return (
    <span
      className={`max-w-[45%] shrink-0 truncate text-right font-sans text-label ${others ? "text-caution" : "text-muted-foreground"}`}
      title={`${words.join(", ")}${writers.some((writer) => writer.kind === "thread" && !writer.sure) ? ". A ? means Mako isn't sure: that thread was only running when the file changed." : ""}`}
    >
      {words.join(", ")}
    </span>
  )
}

export function PromptRewindButton({ requestId }: { requestId?: string }) {
  const viewOnly = useViewOnly()
  return requestId && !viewOnly ? (
    <RewindButton requestId={requestId} position="before" iconOnly />
  ) : null
}
