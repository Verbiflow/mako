import { personNow } from "@/state/screen-origin"
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react"
import { ArrowDownIcon, CheckIcon, ClipboardCopyIcon, DownloadIcon, FileIcon, LayersIcon, XIcon } from "lucide-react"
import { toast } from "sonner"
import { z } from "zod"
import { useShareExpiry } from "@/components/share/use-share-expiry"
import { sharedOutputPath, type SharedOutput } from "@mako/protocol/shares"
import type { RunArtifact } from "@mako/protocol/run-artifacts"
import { AcpPanel } from "@/components/viewer/acp-panel"
import { ConversationSkeleton } from "@/components/viewer/conversation-skeleton"
import { ExpandedFilePreview } from "@/components/viewer/expanded-file-preview"
import { usePinchToOpen } from "@/components/viewer/use-pinch-to-open"
import { CompactPresentationContext, type CompactPresentation } from "@/components/transcript/compact-presentation"
import { ViewOnlyContext } from "@/components/transcript/view-only"
import { TranscriptEndContext, type TranscriptEnd } from "@/components/transcript/transcript-end"
import { installToolKindViews } from "@/desk/tool-kind-views"
import { HarnessIcon } from "@/components/ui/provider-icon"
import { MakoMark } from "@/components/ui/mako-mark"
import { TooltipProvider } from "@/components/ui/tooltip"
import { formatBytes, formatRelative } from "@/lib/format"
import type { FileContents } from "@/lib/types"
import { cn } from "@/lib/utils"
import { acp, useAcp } from "@/state/acp"
import { listLive } from "@/state/live-recovery"
import { threadsStore } from "@/state/thread-store"
import { webHarnessDescriptors } from "../descriptors"
import { webHarnessLabel } from "../labels"
import { useForm } from "../route"
import { PhoneSteps } from "../steps"
import { followShare } from "./follow"
import type { ShareReader } from "./reader"

/**
 * A shared Thread, as anyone with its link sees it: its transcript, the desktop's own (`AcpPanel`), read-only and live,
 * with what its turns made beside it, and Copy as Markdown. A laptop's browser gets the desktop's look; a phone the
 * phone's. Once the share is stopped, the page says so and nothing more.
 */
export function ShareViewer({ reader }: { reader: ShareReader }) {
  const subscribe = useCallback((listener: () => void) => reader.onChange(listener), [reader])
  const thread = useSyncExternalStore(subscribe, () => reader.thread)
  const [stopped, setStopped] = useState(reader.stopped)
  const form = useForm()
  const desk = form === "desk"
  const [made, setMade] = useState(false)
  const conversation = thread?.conversation
  const harness = thread?.harness
  // Opened once per conversation: a fresh read of the Thread (its artifacts' URLs, its place asleep) changes nothing here.
  useEffect(() => {
    const opened = reader.thread
    if (!conversation || !harness || !opened) return
    threadsStore.set({ descriptors: webHarnessDescriptors() })
    listLive([{
      session: { id: conversation, harness, cwd: "", status: "ready", connection: "hibernated", modes: [], currentMode: null, configOptions: [], ...(opened.title && { title: opened.title }) },
      revision: 0,
      createdAt: Date.parse(opened.createdAt),
      elsewhere: "the computer it runs on",
    }])
    acp.activate(personNow(), conversation, false)
    const stop = followShare(reader, conversation, () => setStopped(true))
    return () => {
      stop()
      acp.deactivate(personNow())
    }
  }, [reader, conversation, harness])
  useEffect(() => {
    if (!stopped) return
    reader.release()
  }, [stopped, reader])
  if (stopped) return <ShareStopped />
  if (!thread || !conversation) return null
  const artifacts = thread.artifacts
  return (
    <TooltipProvider delayDuration={350}>
      <ViewOnlyContext value>
        <div data-share-viewer={desk ? "desk" : "phone"} className="flex h-dvh min-h-0 flex-col bg-shell text-foreground">
          <header className={cn("flex shrink-0 items-center gap-2 border-b border-border/60", desk ? "h-11 px-3" : "web-bar px-3")}>
            <MakoMark className="size-4 shrink-0 opacity-70" />
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <h1 className="min-w-0 truncate text-ui font-semibold">{thread.title || "A shared Thread"}</h1>
              <span className="hidden shrink-0 items-center gap-1 text-label text-faint sm:flex">
                <HarnessIcon harness={thread.harness} className="size-3.5" />
                {webHarnessLabel(thread.harness)}
              </span>
              <LiveState asleep={thread.asleep} asOf={thread.asOf} conversation={conversation} />
            </div>
            {artifacts.length ? (
              <button type="button" data-share-made aria-label="What it made" aria-pressed={made} onClick={() => setMade((open) => !open)} className={cn("pressable flex h-7 shrink-0 items-center gap-1.5 px-2 text-label text-muted-foreground hover:bg-fill-hover hover:text-foreground", made && "bg-fill-selected text-foreground")}>
                <LayersIcon className="size-3.5" />{desk ? "What it made " : null}<span className="tabular text-faint">{artifacts.length}</span>
              </button>
            ) : null}
            <CopyMarkdown reader={reader} compact={!desk} />
          </header>
          {thread.asleep ? (
            <p data-share-asleep className="shrink-0 bg-surface px-4 py-1.5 text-center text-label text-faint">
              Its computer is asleep{thread.asOf ? `; this is how it stood ${formatRelative(thread.asOf)}` : ""}. It goes on live once it's back.
            </p>
          ) : null}
          <div className="relative flex min-h-0 flex-1">
            <Transcript desk={desk} conversation={conversation} />
            {made && desk ? (
              <aside className="flex w-[360px] shrink-0 flex-col border-l border-border/60 bg-surface">
                <MadeHeading onClose={() => setMade(false)} count={artifacts.length} />
                <MadeList artifacts={artifacts} />
              </aside>
            ) : null}
            {made && !desk ? (
              <div className="absolute inset-0 z-10 flex flex-col bg-shell">
                <MadeHeading onClose={() => setMade(false)} count={artifacts.length} />
                <MadeList artifacts={artifacts} />
              </div>
            ) : null}
          </div>
        </div>
      </ViewOnlyContext>
    </TooltipProvider>
  )
}

/** The transcript in the form's own look: the desk's on a laptop, the phone's (steps folded to a line) under a finger. */
function Transcript({ desk, conversation }: { desk: boolean; conversation: string }) {
  // The desk's own tool rows (an edit's diff, a command's output), as its transcript draws them.
  useEffect(() => installToolKindViews(), [])
  // Jump to latest in a row of its own under the transcript, never over its words.
  const [away, setAway] = useState(false)
  const [jump, setJump] = useState<{ to: (() => void) | null }>({ to: null })
  const end = useMemo<TranscriptEnd>(() => ({ away: setAway, bind: (to) => setJump({ to }) }), [])
  const active = useAcp((state) => state.activeKey === conversation)
  const drawn = useAcp((state) => (state.conversations[conversation]?.projection?.exchanges.length ?? 0) > 0)
  const hydrated = useAcp((state) => state.conversations[conversation]?.hydrated === true)
  const compact = useMemo<CompactPresentation>(() => (desk ? {} : { steps: (run) => <PhoneSteps key={run.id} run={run} />, navigator: false }), [desk])
  return (
    <TranscriptEndContext value={end}>
    <CompactPresentationContext value={compact}>
      <div className={cn("relative flex min-h-0 min-w-0 flex-1 flex-col", desk ? "desk-live" : "web-live pt-2")} data-conversation={conversation}>
        {active ? <AcpPanel asks={false} compact={!desk} /> : null}
        {!drawn && !hydrated ? (
          <div className="absolute inset-0" aria-busy aria-label="Opening the Thread">
            <ConversationSkeleton />
          </div>
        ) : null}
        {away && jump.to ? (
          <div data-share-jump className="flex shrink-0 justify-center border-t border-border/60 bg-shell py-1.5">
            <button type="button" onClick={() => jump.to?.()} className="pressable flex h-7 items-center gap-1.5 px-3 text-label text-muted-foreground hover:bg-fill-hover hover:text-foreground">
              <ArrowDownIcon className="size-3" />Jump to latest
            </button>
          </div>
        ) : null}
      </div>
    </CompactPresentationContext>
    </TranscriptEndContext>
  )
}

/** Live while its agent works, else when it last moved; asleep, its place is off. */
function LiveState({ asleep, asOf, conversation }: { asleep: boolean; asOf: string | undefined; conversation: string }) {
  const working = useAcp((state) => {
    const live = state.conversations[conversation]
    return live?.kind === "live" && (live.session.status === "running" || live.session.status === "starting")
  })
  if (asleep) return <span className="shrink-0 text-label text-faint">{asOf ? `Asleep · ${formatRelative(asOf)}` : "Asleep"}</span>
  return (
    <span data-share-live={working ? "working" : "idle"} className="flex shrink-0 items-center gap-1.5 text-label text-faint">
      <span aria-hidden className={cn("size-1.5 rounded-full", working ? "bg-positive" : "bg-positive/60")} />
      {working ? "Working" : "Live"}
    </span>
  )
}

/** A conversation's Markdown as its host writes it (`TranscriptDocument`), as far as the page reads it. */
const TranscriptDocumentSchema = z.object({ markdown: z.string() }).loose()

/** The whole conversation as Markdown on the clipboard, as its host writes it for a person (`buildTranscript`). */
function CopyMarkdown({ reader, compact }: { reader: ShareReader; compact: boolean }) {
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)
  const copy = async () => {
    setBusy(true)
    try {
      const document = TranscriptDocumentSchema.safeParse(await reader.call("mako:transcript-document", ["full"])).data
      if (!document) throw new Error("The transcript wasn't read.")
      await navigator.clipboard.writeText(document.markdown)
      setCopied(true)
      setTimeout(() => setCopied(false), 1_600)
    } catch (error) {
      toast.error("The transcript wasn't copied", { description: error instanceof Error ? error.message : String(error) })
    } finally {
      setBusy(false)
    }
  }
  return (
    <button type="button" data-share-copy aria-label="Copy as Markdown" disabled={busy} onClick={() => void copy()} className="pressable flex h-7 shrink-0 items-center gap-1.5 px-2 text-label text-muted-foreground hover:bg-fill-hover hover:text-foreground disabled:opacity-50">
      {copied ? <CheckIcon className="size-3.5" /> : <ClipboardCopyIcon className="size-3.5" />}
      {copied ? "Copied" : compact ? null : "Copy as Markdown"}
    </button>
  )
}

function MadeHeading({ count, onClose }: { count: number; onClose: () => void }) {
  return (
    <div className="flex h-10 shrink-0 items-center gap-2 px-3">
      <h2 className="flex-1 text-ui font-medium">What it made <span className="tabular text-faint">{count}</span></h2>
      <button type="button" aria-label="Close" onClick={onClose} className="pressable flex size-7 items-center justify-center text-muted-foreground hover:bg-fill-hover hover:text-foreground">
        <XIcon className="size-4" />
      </button>
    </div>
  )
}

/** Each thing its turns made, newest first: pictures and recordings shown, anything else opened or saved by its link. */
function MadeList({ artifacts }: { artifacts: readonly RunArtifact[] }) {
  const newest = useMemo(() => [...artifacts].reverse(), [artifacts])
  return (
    <ul data-share-artifacts className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 pb-6">
      {newest.map((artifact) => (
        <li key={artifact.id} data-share-artifact={artifact.kind} className="flex flex-col gap-1.5">
          <MadeItem artifact={artifact} />
        </li>
      ))}
    </ul>
  )
}

/**
 * A picture a turn made opens in the lightbox the transcript's pictures open in, where it zooms and pans as they do
 * (`ZoomImage`); a pinch out on it opens it there too.
 */
function MadePicture({ artifact }: { artifact: RunArtifact }) {
  const [open, setOpen] = useState(false)
  const pinch = usePinchToOpen(() => setOpen(true))
  const file = useMemo<FileContents>(
    () => ({ path: artifact.label, contents: "", size: artifact.bytes, binary: true, truncated: false, media: "image", mimeType: artifact.mime, previewUrl: artifact.url }),
    [artifact],
  )
  return (
    <>
      <button ref={pinch} type="button" aria-label={`Open ${artifact.label}`} onClick={() => setOpen(true)} className="pressable block w-full cursor-zoom-in overflow-hidden bg-raised">
        <img src={artifact.url} alt={artifact.label} loading="lazy" className="block max-h-72 w-full object-contain" />
      </button>
      <ExpandedFilePreview file={file} name={artifact.label} open={open} onOpenChange={setOpen} />
    </>
  )
}

function MadeItem({ artifact }: { artifact: RunArtifact }) {
  const caption = (
    <div className="flex items-center gap-2 text-label">
      <span className="min-w-0 flex-1 truncate text-muted-foreground">{artifact.label}</span>
      <span className="tabular shrink-0 text-faint">{formatBytes(artifact.bytes)}</span>
      <a href={artifact.url} target="_blank" rel="noreferrer" aria-label={`Open ${artifact.label}`} className="pressable flex size-6 shrink-0 items-center justify-center text-faint hover:bg-fill-hover hover:text-foreground">
        <DownloadIcon className="size-3.5" />
      </a>
    </div>
  )
  if (artifact.kind === "image" && artifact.mime !== "image/svg+xml")
    return (
      <>
        <MadePicture artifact={artifact} />
        {caption}
      </>
    )
  if (artifact.kind === "video")
    return (
      <>
        <video src={artifact.url} controls preload="metadata" playsInline {...(artifact.preview_url && { poster: artifact.preview_url })} className="block max-h-72 w-full bg-black" />
        {caption}
      </>
    )
  if (artifact.kind === "audio")
    return (
      <>
        <audio src={artifact.url} controls preload="metadata" className="w-full" />
        {caption}
      </>
    )
  return (
    <a href={artifact.url} target="_blank" rel="noreferrer" className="pressable flex items-center gap-2.5 bg-raised px-2.5 py-2 hover:bg-fill-hover">
      {artifact.preview_url ? <img src={artifact.preview_url} alt="" className="size-9 shrink-0 object-cover" /> : <FileIcon className="size-4 shrink-0 text-muted-foreground" />}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-ui">{artifact.label}</span>
        <span className="block truncate text-label text-faint">{artifact.files ? `${artifact.files.length} files · ` : ""}{formatBytes(artifact.bytes)}</span>
      </span>
      <DownloadIcon className="size-3.5 shrink-0 text-faint" />
    </a>
  )
}

/** A stopped share's page: that, and nothing more. */
export function ShareStopped() {
  return (
    <div data-share-stopped className="flex h-dvh flex-col items-center justify-center gap-4 bg-shell px-8 text-center">
      <MakoMark className="size-8 opacity-60" />
      <p className="text-title font-medium text-foreground">This share was stopped</p>
    </div>
  )
}

/** A link no share was made with. */
export function ShareMissing() {
  return (
    <div data-share-missing className="flex h-dvh flex-col items-center justify-center gap-4 bg-shell px-8 text-center">
      <MakoMark className="size-8 opacity-60" />
      <p className="text-title font-medium text-foreground">This link doesn't open a shared Thread</p>
    </div>
  )
}

/**
 * A share for named people, opened by someone who isn't signed in as one of them: the one way in, signing in to Mako as
 * their own address, and back here after. Who it's for isn't said.
 */
export function ShareSignIn({ why, message }: { why: "signIn" | "other"; message: string }) {
  const next = location.pathname
  const signIn = () => location.assign(`/sign-in?${new URLSearchParams({ next })}`)
  const signOutFirst = async () => {
    // The web app's own sign-out, as its Settings does: this browser's sign-in ends, then the sign-in page opens.
    await fetch("/v1/web/sign-out", { method: "POST", credentials: "same-origin", headers: { "x-mako-web": "1", "content-type": "application/json" }, body: "{}" }).catch(() => undefined)
    signIn()
  }
  return (
    <div data-share-sign-in={why} className="flex h-dvh flex-col items-center justify-center gap-4 bg-shell px-8 text-center">
      <MakoMark className="size-8 opacity-60" />
      <p className="text-title font-medium text-foreground">{message}</p>
      <p className="max-w-[340px] text-ui text-muted-foreground">
        {why === "signIn" ? "It's shared with the people its owner named. Sign in to Mako with your email address to open it." : "It's shared with the people its owner named, and you're signed in as someone else."}
      </p>
      <button type="button" className="web-button" onClick={() => void (why === "signIn" ? signIn() : signOutFirst())}>
        {why === "signIn" ? "Sign in" : "Sign in as someone else"}
      </button>
    </div>
  )
}

export function OutputViewer({ output, token }: { output: SharedOutput; token: string }) {
  const expired = useShareExpiry(output.expiresAt)
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-shell px-6 text-center text-foreground">
      <MakoMark className="size-8 opacity-60" />
      <h1 className="max-w-full text-title font-medium [overflow-wrap:anywhere]">{output.file}</h1>
      <p className="text-ui text-muted-foreground">Version {output.revision} · {output.bytes.toLocaleString()} bytes</p>
      <p className="text-ui text-muted-foreground">{expired ? "Expired" : "Expires"} {new Date(output.expiresAt).toLocaleString()}</p>
      {!expired && <a className="web-button" download href={sharedOutputPath(token)}>Download file</a>}
    </main>
  )
}
