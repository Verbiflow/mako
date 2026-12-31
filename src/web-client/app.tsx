import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react"
import { SquarePenIcon } from "lucide-react"
import { useSwitchFade } from "@/components/ui/use-switch-fade"
import { toast } from "sonner"
import { landTranscriptsAtEnd } from "@/components/transcript/transcript-end"
import { MakoMark } from "@/components/ui/mako-mark"
import { accountListStore, useAccountList } from "./account-list"
import { useWebClient } from "./client"
import { useKeyboardInset } from "./keyboard"
import { ThreadList } from "./list"
import { followNotices } from "./open-notice"
import { PhoneVisitContext, parseRoute, routeHref, useForm, useRoute, type ScreenRoute, type WebForm } from "./route"
import { deskReviewCode, touchReviewCode } from "./review-open"
import { ScreenStack } from "./screens"
import { startedFromHere } from "./started"
import type { StartIn } from "./new-thread"
import { projectPlace } from "./places"
import type { Started } from "./start"
import { tapOnLift } from "./taps"
import { useSeenWhileOpen } from "./read-state"
import { useReadOnOwnerWhenOpened } from "./thread-marks"
import { useThread } from "./use-thread"
import { ReviewLayer } from "./review-layer"
import { FilesLayer } from "./files-layer"
import { arrivedUpdated, takeUpdates } from "./update"
import { chunk } from "@/lib/code-chunk"
import { conversationsChunk, deskComposerChunk, filesScreenChunk, rowMenuChunk, transcriptChunk } from "./chunks"
import { LazyBoundary } from "@/components/ui/lazy-boundary"
import { ScreenFailed, ScreenLoading } from "./code-unavailable"
import { Sheet } from "./sheet"
import { ThreadShell } from "./thread-shell"
import { askSettingsSection } from "./settings-asked"

/**
 * What the list paints without, each a chunk of its own (`chunk`): a Thread (its screen, then its transcript, the
 * desk's live state and its conversations), New, Settings and the toasts. A Thread's and New's are read as soon as the
 * list has painted (`afterFirstPaint`), so they're there by the time one is tapped, and at once when the app opens on one.
 */
const threadChunk = chunk(() => import("./thread"))
const startChunk = chunk(() => import("./new-thread"))
/** The desk, a laptop's browser's form: the desktop app's rail, transcript, composer and palette, its own chunk. */
const deskChunk = chunk(() => import("./desk"))
const Toaster = lazy(() => import("@/components/ui/sonner").then((module) => ({ default: module.Toaster })))
const Settings = lazy(() => import("./settings").then((module) => ({ default: module.Settings })))
const ProjectScreen = lazy(() => import("./project-screen"))
const InboxScreen = lazy(() => import("./inbox-screen").then((module) => ({ default: module.InboxScreen })))
const SetupScreen = lazy(() => import("./setup-screen").then((module) => ({ default: module.SetupScreen })))
const UsagePage = lazy(() => import("./usage-settings").then((module) => ({ default: module.UsagePage })))

/**
 * A Thread's code first, the screen most often opened next, then New's, then a Thread's Changes and Files: one after the
 * other, each has the line to itself, and none is read while a Thread opens, where it would share the line and the main
 * thread with the Thread's own answer.
 */
async function readNextScreens(form: WebForm): Promise<void> {
  await Promise.allSettled([threadChunk.read(), transcriptChunk.read(), conversationsChunk.read()])
  await startChunk.read().catch(() => undefined)
  await rowMenuChunk.read().catch(() => undefined)
  await (form === "desk" ? deskReviewCode : touchReviewCode).read().catch(() => undefined)
  await filesScreenChunk.read().catch(() => undefined)
}

/** Runs `then` in a task of its own once the list's first frame is on screen: work the first paint shouldn't wait on. */
function afterFirstPaint(then: () => void): () => void {
  let task: number | undefined
  const frame = requestAnimationFrame(() => {
    task = window.setTimeout(then, 0)
  })
  return () => {
    cancelAnimationFrame(frame)
    clearTimeout(task)
  }
}

/**
 * The web app: the account's Threads, one open, a new one, and Settings, in the form the browser's input asks for
 * (`useForm`). In a laptop's browser it is the desktop app (`desk.tsx`). On a phone the list stays under and what's open
 * slides over it (Back is the edge swipe, or the system's); a new Thread is a sheet over whatever is open. On a tablet
 * it's two panes under a finger: the list beside what's open, a new Thread opening in the pane.
 */
export function WebApp() {
  const client = useWebClient()
  const [route, navigate, back, visit] = useRoute(client.options.base)
  const form = useForm()
  const wide = form !== "phone"
  const desk = form === "desk"
  useKeyboardInset()
  // What the desk's own pieces ask for by `mako:settings` (a transcript notice's "Update token"): the web's one Settings.
  useEffect(() => {
    const open = (event: Event) => {
      // The section it names ("git#pull-requests"), for the desk's Settings to open at. Under a finger Usage is a
      // screen of its own, and opens as one.
      const section = event instanceof CustomEvent && event.detail ? String(event.detail) : undefined
      if (!desk && section?.split("#")[0] === "usage") {
        navigate({ kind: "settings", section: "usage" })
        return
      }
      if (section) askSettingsSection(section)
      navigate({ kind: "settings" })
    }
    window.addEventListener("mako:settings", open)
    return () => window.removeEventListener("mako:settings", open)
  }, [navigate, desk])
  const signedOut = useAccountList((state) => state.phase === "signed-out")
  // The list paints first: what it doesn't need is read after (the page's own work too, such as its service worker).
  const painted = useAccountList((state) => state.phase !== "starting" && state.phase !== "signed-out")
  const [settled, setSettled] = useState(false)
  // Opened again, the app's files are on this device (its service worker keeps them): a Thread's are read at once, as
  // the list paints from the list kept here. The first time, they wait for the list, which has the network to itself.
  useEffect(() => {
    if (navigator.serviceWorker?.controller) void readNextScreens(form)
  }, [form])
  useEffect(() => {
    if (!painted || settled) return
    return afterFirstPaint(() => {
      setSettled(true)
      // Then the page's own work, so a service worker keeping these files finds them already fetched.
      void readNextScreens(form)
        .catch(() => undefined)
        .then(() => client.options.painted?.())
    })
  }, [painted, settled, client, form])
  // New's sheet is mounted from its first opening on, so it leaves on its own path when closed. Wide, New is a pane.
  const [startOpened, setStartOpened] = useState(false)
  if (route.kind === "new" && !startOpened) setStartOpened(true)
  const [projectStart, setProjectStart] = useState<StartIn>()
  const startPane = wide && route.kind === "new"
  // A screen asked for before its code arrived (opened from an address, or tapped at once) reads it now.
  const threadCode = threadChunk.use()
  const startCode = startChunk.use()
  const deskCode = deskChunk.use()
  // Each read again by Retry, or by itself once online, when it failed (`CodeLine`).
  const conversationsFailed = conversationsChunk.useFailed()
  const conversationsSlow = conversationsChunk.useSlow()
  const threadFailed = threadChunk.useFailed()
  const startFailed = startChunk.useFailed()
  const deskFailed = deskChunk.useFailed()
  // Past their patience still under way: said as still loading, never as a failure (`chunk`).
  const threadSlow = threadChunk.useSlow()
  const startSlow = startChunk.useSlow()
  const deskSlow = deskChunk.useSlow()
  const readThread = useCallback(() => Promise.all([threadChunk.read(), transcriptChunk.read(), conversationsChunk.read()]).then(() => undefined), [])
  const readStart = useCallback(() => startChunk.read().then(() => undefined), [])
  const readDesk = useCallback(() => deskChunk.read().then(() => undefined), [])
  // A laptop's browser: the desk, and with it the desktop's composer, its main input, read together from the first
  // render rather than the composer after the desk has arrived and mounted, so a Thread opened at once finds it here.
  useEffect(() => {
    if (!desk) return
    if (!deskCode) void deskChunk.read().catch(() => undefined)
    void deskComposerChunk.read().catch(() => undefined)
  }, [desk, deskCode])
  // The Thread on screen is read, here: a run that finishes while it's open never lists as "Done".
  const viewing = route.kind === "new" ? route.over : route
  const shownThread = useThread(viewing?.kind === "thread" ? viewing.thread : "")
  const readingFin = viewing?.kind === "thread" && !!viewing.fins?.length
  useSeenWhileOpen(readingFin ? undefined : shownThread)
  // And on every device: a Mark as unread on it, here or elsewhere, is dropped on its owner as it opens (the desk's
  // rail does so itself).
  useReadOnOwnerWhenOpened(client, desk || readingFin ? undefined : shownThread)
  const wantsThread = viewing?.kind === "thread"
  useEffect(() => {
    if (!wantsThread) return
    void conversationsChunk.read().catch(() => undefined)
    if (threadCode) return
    void transcriptChunk.read().catch(() => undefined)
    void threadChunk.read().catch(() => undefined)
  }, [wantsThread, threadCode])
  useEffect(() => {
    if (startOpened && !startCode) void startChunk.read().catch(() => undefined)
  }, [startOpened, startCode])
  useEffect(() => {
    if (signedOut) location.assign(client.options.signInUrl(location.pathname + location.search))
  }, [signedOut, client])
  // A tapped notice, with the app already open (iOS brings it forward as it was): the service worker says where to go,
  // by a message and by a note read as the page comes into view. The Thread it names opens over what's there.
  const navigateRef = useRef(navigate)
  useEffect(() => {
    navigateRef.current = navigate
  }, [navigate])
  useEffect(
    () =>
      followNotices((path) => {
        const [pathname = "/", search = ""] = path.split(/(?=\?)/)
        const next = parseRoute(pathname, search, client.options.base)
        if (next.kind === "new") return
        navigateRef.current(next)
        if (wide && next.kind === "thread") requestAnimationFrame(() => landTranscriptsAtEnd())
      }),
    [client, wide]
  )
  // Under a finger, taps in an open conversation land as the finger lifts, so its redraws while it works never lose one.
  useEffect(() => {
    const root = document.querySelector<HTMLElement>(".web-app")
    if (desk || !root) return
    return tapOnLift(root, (element) => element.closest(".web-live") !== null && element.closest(".web-dock") === null)
  }, [desk])
  // A newer build is taken at a quiet moment, and said once it's here.
  useEffect(() => takeUpdates(client.options.build, client.options.base), [client])
  useEffect(() => void updatedOnArrival(), [])
  // A new Thread is a sheet over what's open, with an address of its own, so Back closes it.
  const under: ScreenRoute = route.kind === "new" ? (route.over ?? { kind: "list" }) : route
  const open = (next: ScreenRoute) => {
    navigate(next, { replace: wide && under.kind !== "list" })
    // The wide pane may already show this Thread. On phones a fresh entry starts at the end on its own.
    if (wide && next.kind === "thread") requestAnimationFrame(() => landTranscriptsAtEnd())
  }
  const onStarted = (started: Started, where: string) => {
    startedFromHere(started.threadId, where)
    navigate({ kind: "thread", thread: started.threadId }, { replace: true })
  }
  const startIn = under.kind === "project" ? projectStart : undefined
  const list = (
    <ThreadList
      wide={wide}
      starting={startPane}
      settings={under.kind === "settings" && !startPane}
      selected={under.kind === "thread" && !startPane ? under.thread : undefined}
      onOpen={(thread) => open({ kind: "thread", thread: thread.id })}
      onNew={() => navigate({ kind: "new", over: under })}
      onSettings={() => open({ kind: "settings" })}
      inbox={under.kind === "inbox" && !startPane}
      onInbox={() => open({ kind: "inbox" })}
    />
  )
  const pane = useRef<HTMLDivElement>(null)
  useSwitchFade(pane, wide ? (startPane ? "new" : under.kind === "thread" ? `thread:${under.thread}` : under.kind) : undefined)
  const detail = startPane ? (
    startCode ? (
      <startCode.StartPane startIn={startIn} onDismiss={back} onStarted={onStarted} />
    ) : startFailed ? (
      <ScreenFailed what="New" retry={readStart} onBack={back} />
    ) : (
      <ScreenLoading what="New" slow={startSlow} />
    )
  ) : under.kind === "thread" ? (
      threadCode && !conversationsFailed && !conversationsSlow ? (
        <threadCode.ThreadScreen
          key={under.thread}
          threadId={under.thread}
          fins={under.fins}
          sessionId={under.session}
          wide={wide}
          onBack={back}
          onSession={(session) => navigate({ kind: "thread", thread: under.thread, session }, { replace: true })}
          onOpenThread={(thread) => open({ kind: "thread", thread })}
        />
      ) : (
        <ThreadShell title={readingFin ? "Fin" : shownThread?.title} onBack={wide ? undefined : back} failed={threadFailed || conversationsFailed} slow={threadSlow || conversationsSlow} retry={readThread} />
      )
    ) : under.kind === "settings" && under.section === "usage" ? (
      // Back is Settings: the entry before on a phone, the pane's Settings again beside the list.
      <LazyBoundary fallback={() => <ScreenFailed what="Usage" onBack={wide ? () => open({ kind: "settings" }) : back} />}>
        <Suspense fallback={<ScreenLoading what="Usage" />}>
          <UsagePage onBack={wide ? () => open({ kind: "settings" }) : back} />
        </Suspense>
      </LazyBoundary>
    ) : under.kind === "settings" ? (
      <LazyBoundary fallback={() => <ScreenFailed what="Settings" onBack={wide ? undefined : back} />}>
        <Suspense fallback={<ScreenLoading what="Settings" />}>
          <Settings onBack={wide ? undefined : back} onSetup={(project) => open({ kind: "setup", project })} onUsage={() => open({ kind: "settings", section: "usage" })} />
        </Suspense>
      </LazyBoundary>
    ) : under.kind === "project" ? (
      <LazyBoundary fallback={() => <ScreenFailed what="The project" onBack={back} />}>
        <Suspense fallback={<ScreenLoading what="the project" />}>
          <ProjectScreen key={under.anchor} anchor={under.anchor} onBack={back} onThread={thread => navigate({ kind: "thread", thread })} onNew={project => {
            setProjectStart({ place: projectPlace(accountListStore.get().rows, project), project })
            navigate({ kind: "new", over: under })
          }} />
        </Suspense>
      </LazyBoundary>
    ) : under.kind === "inbox" ? (
      <LazyBoundary fallback={() => <ScreenFailed what="The Inbox" onBack={wide ? undefined : back} />}>
        <Suspense fallback={<ScreenLoading what="the Inbox" />}>
          <InboxScreen onBack={wide ? undefined : back} onOpen={(thread) => open({ kind: "thread", thread: thread.id })} />
        </Suspense>
      </LazyBoundary>
    ) : under.kind === "setup" ? (
      <LazyBoundary fallback={() => <ScreenFailed what="Setup" onBack={back} />}>
        <Suspense fallback={<ScreenLoading what="Setup" />}>
          <SetupScreen project={under.project} onBack={back} />
        </Suspense>
      </LazyBoundary>
    ) : null
  // Changes belongs to the Thread on screen: anywhere else, it's closed.
  const reviewPlace = under.kind === "thread" ? `thread:${under.thread}` : under.kind
  // New's sheet, the one `StartSheet` draws, held here so a tap before its form's code arrives opens it at once with a
  // line saying it's loading, and the form takes its place in the same sheet.
  const sheet =
    startOpened && !wide ? (
      <Sheet open={route.kind === "new"} onDismiss={back} label="New thread" className="web-start-sheet">
        {route.kind !== "new" ? null : startCode ? <startCode.StartForm startIn={startIn} onStarted={onStarted} /> : startFailed ? <ScreenFailed what="New" retry={readStart} /> : <ScreenLoading what="New" slow={startSlow} className="min-h-40" />}
      </Sheet>
    ) : null
  // The toaster's code failing leaves the page without toasts, never on the window's error screen.
  const toaster = settled ? (
    <LazyBoundary fallback={() => null}>
      <Suspense fallback={null}>
        {desk ? <Toaster position="top-right" offset={{ top: 46, right: 12 }} duration={3000} /> : <Toaster position="top-center" offset={{ top: "calc(env(safe-area-inset-top) + 8px)" }} />}
        <SayUpdated />
      </Suspense>
    </LazyBoundary>
  ) : null
  if (desk)
    return (
      <div className="web-app flex w-full overflow-hidden bg-shell text-foreground" data-form="desk">
        {deskCode ? <deskCode.default route={route} navigate={navigate} back={back} onStarted={onStarted} /> : deskFailed ? <ScreenFailed what="Mako" retry={readDesk} className="bg-shell" /> : <ScreenLoading what="Mako" slow={deskSlow} className="bg-shell" />}
        {toaster}
      </div>
    )
  return (
    <div className="web-app flex w-full overflow-hidden bg-shell text-foreground" data-form={form}>
      {wide ? (
        <>
          <div className="web-rail flex shrink-0 flex-col">{list}</div>
          <main className="relative flex min-w-0 flex-1 flex-col">
            {/* Another Thread (or screen) in the pane fades up in place of the last. */}
            <div ref={pane} className="flex min-h-0 min-w-0 flex-1 flex-col">
              {detail ?? <NothingOpen onNew={() => navigate({ kind: "new", over: under })} />}
            </div>
            <ReviewLayer form={form} place={reviewPlace} />
            <FilesLayer form={form} place={reviewPlace} />
          </main>
        </>
      ) : (
        <main className="relative flex min-w-0 flex-1 flex-col">
          <ScreenStack under={list} top={detail ? <PhoneVisitContext value={visit}>{detail}</PhoneVisitContext> : null} topKey={detail ? routeHref(under, client.options.base).split("?")[0] : undefined} onBack={back} />
          <ReviewLayer form={form} place={reviewPlace} />
          <FilesLayer form={form} place={reviewPlace} />
        </main>
      )}
      {sheet}
      {toaster}
    </div>
  )
}

/** Whether this page is a newer build that just arrived, read once per page (it also puts back the composer's words). */
let arrival: boolean | undefined
function updatedOnArrival(): boolean {
  arrival ??= arrivedUpdated()
  return arrival
}

/** Says "Updated" once, beside the toaster it shows in, after an update took a quiet moment to reload. */
function SayUpdated() {
  useEffect(() => {
    if (updatedOnArrival()) toast.success("Updated", { id: "web-updated", description: "Mako is on its newest version." })
  }, [])
  return null
}

/** The pane with nothing open: the fin, and the one thing to do from here besides picking a Thread. */
function NothingOpen({ onNew }: { onNew: () => void }) {
  return (
    <div className="web-enter flex flex-1 flex-col items-center justify-center gap-5 bg-surface text-center">
      <MakoMark className="size-9 opacity-35" />
      <button type="button" onClick={onNew} className="web-quiet-button gap-2 text-foreground">
        <SquarePenIcon className="size-4 text-muted-foreground" />
        New thread
      </button>
    </div>
  )
}
