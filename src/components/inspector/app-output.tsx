import { useEffect, useRef, useState } from "react"
import { Terminal } from "@xterm/xterm"
import { FitAddon } from "@xterm/addon-fit"
import "@xterm/xterm/css/xterm.css"
import { Shimmer } from "@/components/ui/shimmer"
import { terminalTheme } from "@/lib/terminal-theme"
import { THEME_PAINTED } from "@/state/appearance"
import {
  TERMINAL_LINE_HEIGHT,
  TERMINAL_MINIMUM_CONTRAST,
  drawWithWebgl,
  measureUnicode11,
  terminalFontFamily,
} from "@/lib/terminal-renderer"
import { cn } from "@/lib/utils"
import { usePrefs } from "@/state/prefs"
import {
  checkTitle,
  copyAppFailure,
  formatAgo,
  formatDuration,
  outputsOf,
  sendToAgent,
  showAppOutput,
  threadAppDriver,
  useThreadApp,
  type AppFailure,
  type AppOutputKey,
  type ThreadAppView,
} from "@/state/thread-app"
import { dockButton, dockTab } from "./terminal/dock-tab-style"

/** The app's outputs as tabs at the head of the terminal dock, before the shells. */
export function AppOutputTabs({ cwd, shown }: { cwd: string | undefined; shown: AppOutputKey | undefined }) {
  const view = useThreadApp((state) => (cwd ? state.byCwd[cwd] : undefined))
  if (!cwd || view?.kind !== "ready") return null
  const outputs = outputsOf(view, shown)
  if (!outputs.length) return null
  return (
    <div role="tablist" aria-label="The app's output" className="flex h-full shrink-0 items-stretch">
      {outputs.map((output) => (
        <button
          key={output.key}
          type="button"
          role="tab"
          aria-selected={shown === output.key}
          data-dock-tab
          data-app-output={output.key}
          data-mark={output.mark}
          onClick={() => showAppOutput(cwd, output.key)}
          className={cn(
            dockTab(shown === output.key),
            output.mark === "failed" && "text-negative hover:text-negative",
            output.mark === "waiting" && "text-faint"
          )}
        >
          {output.mark === "running" ? <Shimmer text={output.label} /> : output.label}
        </button>
      ))}
    </div>
  )
}

/** What one of the app's processes or checks printed, read-only, in the terminal's own renderer. */
export function AppOutputView({ cwd, outputKey }: { cwd: string; outputKey: AppOutputKey }) {
  const host = useRef<HTMLDivElement>(null)
  const fontSize = usePrefs((prefs) => prefs.terminalFontSize)
  const fontFamily = usePrefs((prefs) => prefs.terminalFontFamily)
  const view = useThreadApp((state) => state.byCwd[cwd])
  // The selected output's controls stay current even if its pane's strip is offscreen.
  useEffect(() => threadAppDriver()?.watch?.(cwd), [cwd])

  useEffect(() => {
    const element = host.current
    const driver = threadAppDriver()
    if (!element || !driver) return
    const style = getComputedStyle(element)
    const terminal = new Terminal({
      disableStdin: true,
      cursorStyle: "bar",
      cursorInactiveStyle: "none",
      fontFamily: terminalFontFamily(fontFamily, style),
      fontSize,
      lineHeight: TERMINAL_LINE_HEIGHT,
      minimumContrastRatio: TERMINAL_MINIMUM_CONTRAST,
      scrollback: 5_000,
      convertEol: true,
      allowProposedApi: true,
      overviewRuler: { width: 8 },
      theme: terminalTheme(style),
    })
    const fit = new FitAddon()
    terminal.loadAddon(fit)
    measureUnicode11(terminal)
    terminal.open(element)
    const stopWebgl = drawWithWebgl(terminal, () => {
      if (element.isConnected && element.clientWidth > 0) fit.fit()
    })
    const hideCursor = "\x1b[?25l"
    terminal.write(hideCursor)
    const unsubscribe = driver.subscribeOutput(cwd, outputKey, (text, reset) => {
      if (reset) terminal.reset()
      terminal.write(reset ? hideCursor + text : text)
    })
    const resize = new ResizeObserver(() => {
      if (element.isConnected && element.clientWidth > 0) fit.fit()
    })
    resize.observe(element)
    fit.fit()
    // A change of look recolours this terminal in place, never building it again (Auto's flip of light and dark too).
    const recolour = () => {
      terminal.options.theme = terminalTheme(getComputedStyle(element))
    }
    document.addEventListener(THEME_PAINTED, recolour)
    return () => {
      document.removeEventListener(THEME_PAINTED, recolour)
      unsubscribe()
      resize.disconnect()
      stopWebgl()
      terminal.dispose()
    }
  }, [cwd, outputKey, fontSize, fontFamily])

  return (
    <div data-app-output-view={outputKey} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <FailureBar cwd={cwd} view={view} outputKey={outputKey} />
      <div className="terminal-viewport min-h-0 flex-1 bg-terminal py-2.5 pr-1 pl-3">
        <div ref={host} className="h-full" />
      </div>
    </div>
  )
}

/** One line over a crashed process's or failed check's output, with the two things worth doing next. */
function FailureBar({ cwd, view, outputKey }: { cwd: string; view: ThreadAppView | undefined; outputKey: AppOutputKey }) {
  const failure = failureOf(view, outputKey)
  if (!failure) return null
  return <Failure key={`${outputKey}:${failure.at}`} cwd={cwd} failure={failure} />
}

function Failure({ cwd, failure }: { cwd: string; failure: ShownFailure }) {
  const [asked, setAsked] = useState(false)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!asked) return
    const timer = setTimeout(() => setAsked(false), 2_400)
    return () => clearTimeout(timer)
  }, [asked])
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1_600)
    return () => clearTimeout(timer)
  }, [copied])
  return (
    <div role="alert" className="dock-alert flex h-11 shrink-0 items-center gap-2 bg-terminal pr-2 pl-3">
      <p className="mr-2 min-w-0 flex-1 truncate text-ui">
        <span className="font-medium text-negative">{failure.title}</span>
        <span className="text-muted-foreground"> {failure.detail}</span>
      </p>
      <button
        type="button"
        data-app-action="restart"
        className={dockButton("plain")}
        onClick={() => {
          if ("process" in failure) threadAppDriver()?.restart(cwd)
          else if ("check" in failure) threadAppDriver()?.runCheck(cwd, failure.check.tier, failure.step ? [failure.step.name] : undefined)
          else threadAppDriver()?.start(cwd)
        }}
      >
        {"process" in failure ? "Restart" : "check" in failure ? "Run again" : "Try again"}
      </button>
      <button
        type="button"
        data-app-action="copy-failure"
        title="Copy what happened and what it printed, to paste into any chat or issue"
        className={dockButton("plain")}
        onClick={() => {
          void copyAppFailure(cwd, failure, { notify: false }).then((done) => done && setCopied(true))
        }}
      >
        <span key={String(copied)} className="changing-label">
          {copied ? "Copied" : "Copy"}
        </span>
      </button>
      <button
        type="button"
        data-app-action="send-to-agent"
        data-asked={asked || undefined}
        disabled={asked}
        className={cn(dockButton("primary"), "disabled:opacity-100 data-asked:bg-fill-selected data-asked:text-foreground")}
        onClick={() => {
          void sendToAgent(cwd, failure)
          setAsked(true)
        }}
      >
        <span key={String(asked)} className="changing-label">
          {asked ? "Added to your message" : "Ask the agent to fix it"}
        </span>
      </button>
    </div>
  )
}

/** A failure as the bar words it. */
type ShownFailure = AppFailure & { at: number | undefined; title: string; detail: string }

function failureOf(view: ThreadAppView | undefined, key: AppOutputKey): ShownFailure | undefined {
  if (view?.kind !== "ready") return undefined
  if (key.startsWith("process:")) {
    const process = view.processes.find((entry) => `process:${entry.name}` === key)
    if (!process?.exit || process.exit.code === 0) return undefined
    return {
      process,
      at: process.exit.at,
      title: `${process.name} stopped`,
      detail: `with code ${process.exit.code}, ${formatDuration(process.exit.afterMs)} after it started`,
    }
  }
  if (key === "prepare") {
    const exit = view.prepare?.exit
    if (!view.prepare || !exit) return undefined
    return { prepare: view.prepare, at: exit.at, title: "Install failed", detail: `with code ${exit.code}, so the app didn't start` }
  }
  if (key.startsWith("check:")) {
    const [, tier, name] = key.split(":")
    const check = view.checks.find((entry) => entry.tier === tier)
    const step = name === undefined ? undefined : check?.steps?.find((entry) => entry.name === name)
    if (check && step) {
      if (step.state !== "failed") return undefined
      return { check, step, at: step.at, title: `${step.name} failed`, detail: `in the ${checkTitle(check.tier).toLowerCase()}${step.at ? `, ${formatAgo(step.at, Date.now())}` : ""}` }
    }
    if (name !== undefined || check?.state !== "failed") return undefined
    return { check, at: check.at, title: `${checkTitle(check.tier)} failed`, detail: check.at ? formatAgo(check.at, Date.now()) : "" }
  }
  return undefined
}
