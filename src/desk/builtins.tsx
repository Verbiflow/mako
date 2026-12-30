import { claimOpen } from "@/state/screen-origin"
import { CodePiece } from "@/components/ui/code-piece"
import { controlPanelCode, filesCode, simulatorCode } from "@/desk/pieces"
import { AgentsPanel } from "@/components/inspector/agents-lazy"
import { SetupPanel, SetupReading } from "@/components/inspector/setup-panel"
import { useSetupOffered } from "@/components/inspector/setup-offered"
import { setSetupDrafter, setupDrafter } from "@/state/setup"
import { actions } from "@/state/session"
import { ControlPreviewOverlay } from "@/components/inspector/control-preview-overlay"
import { AppshotButton } from "@/components/composer/appshot-button"
import { AppshotShortcutHost } from "@/components/composer/appshot-flight"
import { ElementPickButton, ElementPickDialog } from "@/components/composer/element-pick-button"
import { installComposerNotices } from "@/desk/notices"
import { elementPicks, elementPicksStore } from "@/state/element-picks"
import { simulatorSetupStore } from "@/state/simulator-setup"
import { simulators, simulatorsRunnable, simulatorsStore } from "@/state/simulators"
import {
  MonitorIcon,
  PackageIcon,
  FolderTreeIcon,
  FileDiffIcon,
  SmartphoneIcon,
  TerminalSquareIcon,
  GitPullRequestIcon,
} from "lucide-react"
import { registerSlot } from "@/extend/slots"
import { registerCommand } from "@/extend/commands"
import { QuoteReplyOverlay } from "@/components/transcript/quote-reply"
import { quoteSelectionCommand } from "@/components/transcript/quote-reply-selection"
import { registerSurface } from "@/extend/surfaces"
import { IdentityRow } from "@/components/identity/identity-row"
import { ChangesPanel } from "@/components/inspector/changes-lazy"
import { PullsActions, PullsPanel, PullsReading } from "@/components/pulls/pulls-panel"
import { usePullsOffered } from "@/components/pulls/pulls-offered"
import { AgentsReading, ChangesReading, ControlReading } from "@/components/stage/side-readings"
import { AGENTS_LABEL, useAgentsLabel, useAgentsOffered } from "@/state/agents-offered"
import { ApexMark } from "@/components/ui/apex-mark"
import { OutputPanel } from "@/components/inspector/output-lazy"
import { installToolKindViews } from "@/desk/tool-kind-views"
import { whenIdle } from "@/lib/idle"

/**
 * The desk's own contributions, registered through exactly the same public
 * API an extension would use. Nothing here is privileged: an extension can
 * re-register any of these ids and take the surface over.
 */

export function installBuiltins(): () => void {
  const disposers = [
    whenIdle(() => void import("@/components/inspector/changes-panel"), { timeout: 1_000 }),
    registerSurface({
      id: "changes",
      label: "Changes",
      icon: FileDiffIcon,
      render: ChangesPanel,
      order: 0,
      reading: ChangesReading,
    }),
    // The project's pull requests and issues across its repositories, beside Changes; offered with a GitHub remote.
    registerSurface({
      id: "pulls",
      label: "Pull requests",
      icon: GitPullRequestIcon,
      render: PullsPanel,
      order: 0.5,
      reading: PullsReading,
      actions: PullsActions,
      useOffered: usePullsOffered,
    }),
    registerSurface({
      id: "files",
      label: "Files",
      icon: FolderTreeIcon,
      render: () => <CodePiece code={filesCode} what="Files">{({ FileTree }) => <FileTree />}</CodePiece>,
      order: 1,
    }),
    registerSurface({
      id: "output",
      label: "Output",
      icon: TerminalSquareIcon,
      render: OutputPanel,
      order: 2,
      placement: "bottom",
      minHeight: 180,
    }),
    registerSurface({
      id: "control",
      label: "Control",
      icon: MonitorIcon,
      render: () => <CodePiece code={controlPanelCode} what="Control">{({ ControlPreviewPanel }) => <ControlPreviewPanel />}</CodePiece>,
      order: 3,
      reading: ControlReading,
    }),
    // An Apex's Overview, and any other Session's Agents: one surface, named by what's on screen.
    registerSurface({ id: "agents", label: AGENTS_LABEL, icon: ApexMark, render: AgentsPanel, order: 4, reading: AgentsReading, useOffered: () => useAgentsOffered(), useLabel: () => useAgentsLabel() }),
    registerSurface({ id: "setup", label: "Setup", icon: PackageIcon, render: SetupPanel, order: 6, reading: SetupReading, useOffered: useSetupOffered }),
    installSetupDrafter(),
    installSimulatorSurface(),
    // Identity, through the same slots a plugin would use. It lives in the
    // rail's footer and only there: the titlebar carried the same avatar six
    // inches away from it, and one account needs one place to be.
    registerSlot("identity", "rail.footer", IdentityRow, -10),
    registerSlot("control-preview", "transcript.overlay", ControlPreviewOverlay),
    // Quoting an answer: the floating button over a selection, and the same as a chord.
    registerSlot("quote-reply", "transcript.overlay", QuoteReplyOverlay),
    registerCommand(quoteSelectionCommand),
    registerSlot("appshot", "composer.controls", AppshotButton, -10),
    // The global capture shortcut: held while a window is open, and the capture's flight into the draft.
    registerSlot("appshot-shortcut", "titlebar.trailing", AppshotShortcutHost),
    // Pointing at an element in a browser tab: the + menu's row, the line
    // while a pick runs, and the palette's chooser.
    registerSlot("element-pick", "composer.controls", ElementPickButton, -9),
    registerSlot("element-pick-dialog", "titlebar.trailing", ElementPickDialog),
    registerCommand({
      id: "element-pick.choose",
      title: "Pick an element in the browser",
      section: "Workspace",
      keywords: "select element inspect browser tab chrome component dom picker",
      run: () => elementPicks.choose(true),
    }),
    registerCommand({
      id: "element-pick.cancel",
      title: "Cancel the element pick",
      section: "Workspace",
      when: () => Boolean(elementPicksStore.get().active),
      run: () => elementPicks.cancel(),
    }),
    ...installComposerNotices(),

    // Views by the shared kind: the desk's, and a shared Thread's page's (`tool-kind-views.tsx`).
    installToolKindViews(),
  ]
  return () => disposers.forEach((dispose) => dispose())
}

/**
 * The words written into the composer that's on screen once the new Thread's frame is drawn; true when a composer took
 * them (it marks the event handled), so a draft nobody received isn't taken for one.
 */
function composeDraft(text: string): Promise<boolean> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve(!window.dispatchEvent(new CustomEvent("mako:compose", { detail: { text }, cancelable: true })))))
}

/** A new Thread of the project, as the person asked for a setup request just now. */
function draftInNewThread(root: string): Promise<boolean> {
  return actions.newConversationIn(claimOpen(), root)
}

/** Setup's requests (a tool into the recipe, a file into its carry) start a Thread of the project with the words written. */
function installSetupDrafter(): () => void {
  setSetupDrafter(setupDrafter(draftInNewThread, composeDraft))
  return () => setSetupDrafter(undefined)
}

/** The simulator panel, offered only while a host here can run one: until then Settings › Integrations sets one up. */
function installSimulatorSurface(): () => void {
  let unregister: (() => void) | undefined
  const sync = () => {
    const runnable = simulatorsRunnable(simulatorsStore.get().listed)
    if (runnable && !unregister) {
      unregister = registerSurface({
        id: "simulator",
        label: "Simulator",
        icon: SmartphoneIcon,
        render: () => <CodePiece code={simulatorCode} what="Simulator">{({ SimulatorPanel }) => <SimulatorPanel />}</CodePiece>,
        order: 5,
      })
    } else if (!runnable && unregister) {
      unregister()
      unregister = undefined
    }
  }
  const stopListening = simulatorsStore.subscribe(sync)
  let setup = simulatorSetupStore.get().setup
  // The setup line changing (Xcode installed, the tools in) is when a host may have become able to run one.
  const stopSetup = simulatorSetupStore.subscribe(() => {
    if (simulatorSetupStore.get().setup === setup) return
    setup = simulatorSetupStore.get().setup
    void simulators.load()
  })
  void simulators.load()
  return () => {
    stopListening()
    stopSetup()
    unregister?.()
  }
}

