import { useEffect } from "react"
import { openPullsPage } from "@/components/pulls/open-pulls-page"
import { openNewApex } from "@/state/apexes"
import { setupLeftStore, showSetupChecklist } from "@/state/setup-checklist"
import {
  commands,
  isTypingTarget,
  keysFor,
  matchesChord,
  registerCommands,
  type DeskCommand,
} from "@/extend/commands"
import { installBuiltins } from "@/desk/builtins"
import { installProjectCommands } from "@/desk/project-commands"
import { actions, currentTurnRunning, store } from "@/state/session"
import { git } from "@/state/git"
import { commitDrafts, draftRepository } from "@/state/commit-drafts"
import { currentCommitModel } from "@/state/commit-model"
import { prefsStore, setPref, togglePref } from "@/state/prefs"
import { updates, updatesStore } from "@/state/updates"
import { application, applicationStore } from "@/state/application"
import { openInterfacePreview, reloadInterface } from "@/state/development"
import { stage } from "@/state/stage"
import { canStepTurns, stepReviewTurn } from "@/state/review-scope"
import { hiddenAppProject, openProjectSetup } from "@/state/project-setup"
import { showSetupFor } from "@/state/thread-app"
import { surfaces } from "@/extend/surfaces"
import { tabsStore } from "@/state/tabs"
import {
  closeSessionDraft,
  currentOnScreen,
  currentThreadTabs,
  newSessionInThread,
  sessionTabTitle,
  stepThreadSession,
  threadHasTabs,
  type SessionTab,
} from "@/state/thread-sessions"
import { archiveSessionTab, hasThreadUndo, threadUndoLabel, undoLastThreadChange } from "@/state/session-archive"
import { chatPanes, engageWorkbenchPane, splitOnScreenSession } from "@/state/session-panes"
import { search } from "@/state/search"
import { cycleComposerRole } from "@/state/composer-settings"
import { togglePlanMode } from "@/state/plan-mode"
import { applyModelSlot } from "@/state/model-order"
import { AGENT_TAB_ID, viewer, viewerStore } from "@/state/viewer"
import { markAllSeen } from "@/state/notifications"
import { inboxShortcut } from "@/components/inbox/open-inbox"
import { toggleAutomations } from "@/state/automations-view"
import { terminalActions, terminalStore } from "@/state/terminal"
import { terminalGroupFor } from "@/lib/terminal-layout"
import { toast } from "sonner"
import { chooseInFinder, openProjectPalette } from "@/state/open-project"
import { localWords } from "@mako/protocol/computer-words"
import { openSettings } from "@/lib/open-settings"

const openPalette = () => {
  window.dispatchEvent(new CustomEvent("mako:palette"))
}
const focusComposer = () => {
  window.dispatchEvent(new CustomEvent("mako:focus-composer"))
}

/** 1-9 from a keyboard event, or 0 if this was not a digit. */
function digitOf(event: KeyboardEvent): number {
  if (/^[1-9]$/.test(event.key)) return Number(event.key)
  if (/^Digit[1-9]$/.test(event.code)) return Number(event.code.slice(5))
  return 0
}

/** Move `delta` tabs along the strip, wrapping at both ends. */
function stepTab(delta: number) {
  const { tabs, activeId } = tabsStore.get()
  if (tabs.length < 2) return
  const at = tabs.findIndex((tab) => tab.id === activeId)
  const next = tabs[(at + delta + tabs.length) % tabs.length]
  if (next) void actions.switchTab(next.id)
}

function closeActiveTab() {
  const state = viewerStore.get()
  const pane =
    state.panes.find((candidate) => candidate.id === state.focusedPaneId) ??
    state.panes[0]
  if (pane?.activeId && pane.activeId !== AGENT_TAB_ID) {
    viewer.closeTab(pane.id, pane.activeId)
    return
  }
  if (closeSessionDraft()) return
  const tabId = tabsStore.get().activeId
  if (tabId) void actions.closeTab(tabId)
}

/** The Session tab on screen, when a Thread's Session is what the conversation area shows. */
function onScreenSessionTab(): { tab: Extract<SessionTab, { kind: "session" }>; thread: string; title: string } | null {
  const here = currentOnScreen()
  if (!here.thread || !here.session) return null
  const tab = currentThreadTabs(here.thread).find((candidate) => candidate.kind === "session" && candidate.id === here.session)
  if (tab?.kind !== "session") return null
  return { tab, thread: here.thread, title: sessionTabTitle(tab) }
}

/** Advance to the next effort level the current model actually supports. */
function cycleEffort() {
  const meta = store.get().meta
  if (!meta) return
  const levels = meta.thinkingLevels
  if (levels.length <= 1) return
  const index = levels.indexOf(meta.thinkingLevel)
  void actions.setThinking(levels[(index + 1) % levels.length])
}

/** Changes offers turns to step through, and the keys aren't a field's: Option-[ writes a quotation mark there. The palette's own field doesn't count, so it lists them. */
function stepsTurns(): boolean {
  const active = document.activeElement
  return canStepTurns() && (!isTypingTarget(active) || Boolean(active?.closest("[data-command-palette]")))
}

const DESK_COMMANDS: DeskCommand[] = [
  {
    id: "view.notifications",
    title: "Focus notifications",
    section: "View",
    keys: "alt+t",
    run: () => document.querySelector<HTMLElement>("[data-sonner-toaster]")?.focus(),
  },
  {
    id: "attention.next",
    title: "Open the Inbox",
    section: "View",
    keys: "mod+shift+u",
    hint: "Everything that needs you, across Threads and Fins; again, or Enter, opens the first",
    keywords: "inbox needs you approvals questions next attention",
    run: inboxShortcut,
  },
  {
    id: "view.automations",
    title: "Automations",
    section: "View",
    keys: "mod+shift+a",
    hint: "Agents that start on a schedule, a commit or an event, and changes agents propose to them",
    keywords: "automation schedule cron trigger recurring run proposal",
    run: toggleAutomations,
  },
  {
    id: "attention.clear",
    title: "Mark every notification seen",
    section: "View",
    run: markAllSeen,
  },
  {
    id: "view.command-palette",
    title: "Open command palette",
    section: "View",
    keys: "mod+k",
    run: openPalette,
  },
  {
    id: "session.new",
    title: "New thread",
    section: "Session",
    keys: "mod+n",
    run: () => void actions.newSession(),
  },
  {
    id: "apex.new",
    title: "New Apex",
    section: "Agent",
    hint: "A Thread that owns an area of work: its Fins, its plan and its rules",
    keywords: "lead orchestrate team owner area",
    run: () => openNewApex(),
  },
  {
    id: "session.new-chat",
    title: "New chat",
    section: "Session",
    hint: "A thread outside any project, in a folder of its own under ~/Mako/Chats",
    keys: "mod+shift+n",
    run: () => void actions.newChat(),
  },
  {
    id: "tab.new",
    title: "New tab",
    section: "Session",
    hint: "A new session in the Thread on screen, any agent; outside a Thread, another attached session",
    keys: "mod+t",
    run: () => {
      if (!newSessionInThread()) void actions.openTab()
    },
  },
  {
    id: "tab.close",
    title: "Close active tab",
    section: "Session",
    hint: "Closes the active file or new tab, or detaches the active session",
    keys: "mod+w",
    run: closeActiveTab,
  },
  {
    id: "tab.next",
    title: "Next tab",
    section: "Session",
    hint: "The Thread's next session, or the next attached session",
    keys: "mod+shift+]",
    when: () => threadHasTabs() || tabsStore.get().tabs.length > 1,
    run: () => {
      if (!stepThreadSession(1)) stepTab(1)
    },
  },
  {
    id: "tab.previous",
    title: "Previous tab",
    section: "Session",
    hint: "The Thread's previous session, or the previous attached session",
    keys: "mod+shift+[",
    when: () => threadHasTabs() || tabsStore.get().tabs.length > 1,
    run: () => {
      if (!stepThreadSession(-1)) stepTab(-1)
    },
  },
  {
    id: "chat.split",
    title: "Split chat",
    section: "Session",
    hint: "Moves this session to a new pane beside the Thread's next one. To see two Threads, drag one from the sidebar into the chat",
    keys: "mod+\\",
    when: () => chatPanes().length === 0 && onScreenSessionTab() !== null,
    run: () => void splitOnScreenSession(),
  },
  {
    id: "chat.focus-other-pane",
    title: "Focus other chat pane",
    section: "Session",
    hint: "Its session becomes the one you're talking to, with the caret in its composer",
    keys: "mod+shift+\\",
    when: () => chatPanes().length > 1,
    run: () => {
      const other = chatPanes().find((pane) => pane !== viewerStore.get().focusedPaneId)
      if (other) engageWorkbenchPane(other)
    },
  },
  {
    id: "session.open-transcript",
    title: "Open this session's transcript",
    section: "Session",
    hint: "A document tab that updates while it runs",
    keywords: "transcript markdown read conversation document",
    when: () => onScreenSessionTab() !== null,
    run: () => {
      const found = onScreenSessionTab()
      if (found) void viewer.openTranscript({ live: found.tab.presence?.key, path: found.tab.ref?.path ?? found.tab.presence?.threadPath }, found.title)
    },
  },
  {
    id: "thread.archive-session",
    title: "Archive this session",
    section: "Session",
    hint: "The thread's other sessions stay",
    when: () => threadHasTabs() && onScreenSessionTab() !== null,
    run: () => {
      const found = onScreenSessionTab()
      if (found) void archiveSessionTab(found.tab, found.thread)
    },
  },
  {
    id: "thread.undo",
    title: "Undo archiving the session",
    section: "Session",
    get hint() {
      return threadUndoLabel()
    },
    keywords: "undo archive restore",
    when: hasThreadUndo,
    run: undoLastThreadChange,
  },
  {
    id: "session.focus-composer",
    title: "Focus the composer",
    section: "Session",
    keys: "mod+l",
    run: focusComposer,
  },
  {
    id: "session.stop",
    title: "Stop the current turn",
    section: "Session",
    keys: "mod+escape",
    when: currentTurnRunning,
    run: () => void actions.stopCurrentTurn(),
  },
  {
    id: "session.compact",
    title: "Compact the conversation",
    section: "Session",
    hint: "Summarize history to free context",
    run: () => void actions.compact(),
  },
  {
    id: "session.auto-compact",
    title: "Toggle auto-compaction",
    section: "Session",
    run: () => void actions.setAutoCompaction(!(store.get().meta?.autoCompaction ?? true)),
  },
  {
    id: "workspace.open",
    title: "Open project…",
    section: "Workspace",
    keys: "mod+o",
    hint: localWords("A recent project, a folder on this Mac, a path, or a GitHub repository to clone"),
    keywords: "project folder open clone github repository new empty directory path",
    when: () => store.get().machine.chooseFolder,
    run: () => openProjectPalette(),
  },
  {
    id: "workspace.switch-project",
    title: "Choose a folder…",
    section: "Workspace",
    keys: "mod+shift+o",
    hint: "On a new Thread, its project menu; anywhere else, the folder chooser",
    keywords: "finder folder chooser project switch",
    when: () => store.get().machine.chooseFolder,
    run: () => {
      const chip = document.querySelector<HTMLButtonElement>("[data-project-chip]")
      if (chip) chip.click()
      else chooseInFinder()
    },
  },
  {
    id: "changes.earlier-turn",
    title: "Review the earlier turn",
    section: "Workspace",
    keys: "alt+[",
    hint: "Changes steps to the turn before the one it shows, or from another scope to the last turn; [ in the stream",
    keywords: "changes review turn previous back step diff",
    when: stepsTurns,
    run: () => void stepReviewTurn(-1),
  },
  {
    id: "changes.later-turn",
    title: "Review the later turn",
    section: "Workspace",
    keys: "alt+]",
    hint: "Changes steps to the turn after the one it shows; ] in the stream",
    keywords: "changes review turn next forward step diff",
    when: stepsTurns,
    run: () => void stepReviewTurn(1),
  },
  {
    id: "workspace.clone",
    title: "Clone from GitHub…",
    section: "Workspace",
    keywords: "clone github repository git project",
    when: () => store.get().machine.chooseFolder,
    run: () => openProjectPalette({ mode: "clone" }),
  },
  {
    id: "workspace.new-project",
    title: "New empty project…",
    section: "Workspace",
    keywords: "create new empty project folder git init",
    when: () => store.get().machine.chooseFolder,
    run: () => openProjectPalette({ mode: "create" }),
  },
  {
    id: "workspace.own-branch",
    title: "Own branch or project folder",
    section: "Workspace",
    keys: "mod+shift+b",
    hint: "Where the next Thread makes changes; on an open Thread, its menu",
    keywords: "worktree branch project folder new thread",
    when: () => Boolean(store.get().git?.root),
    run: () => {
      const here = currentOnScreen()
      if (here.draft) return
      if (here.thread) {
        document.querySelector<HTMLButtonElement>('[data-workspace-scope="thread"]')?.click()
        return
      }
      setPref("newThreadsInWorktree", !prefsStore.get().newThreadsInWorktree)
    },
  },
  {
    id: "workspace.generate-commit",
    title: "Draft a commit message",
    section: "Workspace",
    keys: "mod+shift+g",
    hint: "From the diff, with your API key",
    run: async () => {
      stage.open("changes")
      const { model, status } = await currentCommitModel()
      if (!model || status.kind === "disconnected") {
        openSettings("git#commit-messages")
        return
      }
      const cwd = draftRepository(store.get())
      if (cwd) void commitDrafts.generate(cwd)
    },
  },
  {
    id: "workspace.stage-all",
    title: "Stage every change",
    section: "Workspace",
    run: () => void git.stageAll(),
  },
  {
    id: "workspace.push",
    title: "Push the current branch",
    section: "Workspace",
    hint: "Publishes work outside this machine",
    run: () => void git.push(),
  },
  {
    id: "workspace.refresh-git",
    title: "Refresh git status",
    section: "Workspace",
    run: () => void actions.refreshGit(),
  },
  {
    id: "workspace.show-run-app",
    title: "Show Run app",
    section: "Workspace",
    hint: "Bring back the app control you hid for this project",
    keywords: "app setup recipe hidden unhide",
    when: () => Boolean(hiddenAppProject()),
    run: () => {
      const project = hiddenAppProject()
      if (project) showSetupFor(project.root)
    },
  },
  {
    id: "model.pick",
    title: "Switch model…",
    section: "Model",
    keys: "mod+shift+m",
    hint: "Search every authenticated model",
    // The palette, in its models: favourites, then recent, then the rest.
    run: () => window.dispatchEvent(new CustomEvent("mako:palette", { detail: { scope: "models" } })),
  },
  {
    id: "model.cycle-effort",
    title: "Cycle reasoning effort",
    section: "Model",
    keys: "mod+.",
    run: cycleEffort,
  },
  {
    id: "composer.cycle-effort",
    title: "Cycle the provider's effort",
    section: "Model",
    keys: "mod+shift+/",
    hint: "Only the levels this provider reports",
    run: () => {
      const landed = cycleComposerRole("reasoning")
      toast(
        landed ? `Effort: ${landed}` : "This model reports no effort to change"
      )
    },
  },
  {
    id: "composer.toggle-speed",
    title: "Toggle the fast lane",
    section: "Model",
    keys: "mod+shift+.",
    hint: "Only where the model reports a speed option",
    run: () => {
      const landed = cycleComposerRole("speed")
      toast(
        landed ? `Fast lane: ${landed}` : "This model reports no fast lane"
      )
    },
  },
  {
    id: "composer.toggle-plan",
    title: "Toggle plan mode",
    section: "Model",
    hint: "Shift+Tab in the composer · the agent plans before changing anything",
    run: () => {
      void togglePlanMode().then(
        (on) => toast(on === null ? "This agent has no plan mode" : on ? "Plan mode on" : "Plan mode off"),
        (error) =>
          toast.error("Plan mode did not change", {
            description: error instanceof Error ? error.message : String(error),
          })
      )
    },
  },
  ...[1, 2, 3, 4, 5].map((slot) => ({
    // The ID keeps its old name, so a chord the person rebound stays theirs.
    id: `composer.loadout-${slot}`,
    title: `Use your model ${slot}`,
    section: "Model" as const,
    keys: `mod+ctrl+${slot}`,
    run: () => applyModelSlot(slot),
  })),
  {
    id: "model.refresh",
    title: "Reload model catalog",
    section: "Model",
    run: () => void actions.refreshModels(),
  },
  {
    id: "view.toggle-rail",
    title: "Toggle the session list",
    section: "View",
    keys: "mod+b",
    run: () => togglePref("railOpen"),
  },
  {
    id: "view.toggle-diff",
    title: "Toggle the diff pane",
    section: "View",
    keys: "mod+shift+d",
    hint: "The changed file's contents, beneath the file list",
    run: () => {
      stage.open("changes")
      togglePref("autoOpenDiff")
    },
  },
  {
    id: "view.search",
    title: "Search everything…",
    section: "View",
    keys: "mod+shift+f",
    hint: "File contents and every conversation, in one query",
    run: () => search.open(),
  },
  {
    id: "view.search-sessions",
    title: "Search sessions…",
    section: "View",
    keys: "mod+shift+l",
    run: () => {
      setPref("railOpen", true)
      setPref("railMode", "threads")
      requestAnimationFrame(() =>
        window.dispatchEvent(new CustomEvent("mako:search-threads"))
      )
    },
  },
  {
    id: "view.quick-open",
    title: "Open a file…",
    section: "View",
    keys: "mod+p",
    hint: "Find any file in the project by name",
    run: () => window.dispatchEvent(new CustomEvent("mako:quick-open")),
  },
  {
    id: "view.files",
    title: "Show the project files",
    section: "View",
    keys: "mod+shift+e",
    hint: "Browse the folder the agent is working in",
    run: () => {
      setPref("railOpen", true)
      setPref("railMode", "files")
    },
  },
  {
    id: "view.threads",
    title: "Show the thread list",
    section: "View",
    run: () => {
      setPref("railOpen", true)
      setPref("railMode", "threads")
    },
  },
  {
    id: "view.toggle-companion",
    title: "Toggle the right sidebar",
    section: "View",
    keys: "mod+alt+b",
    hint: "Hide the right sidebar, or bring back its last section",
    run: () => stage.toggleCompanion(),
  },
  {
    id: "view.changes",
    title: "Show changed files",
    section: "View",
    run: () => stage.toggle("changes"),
  },
  {
    id: "view.pulls",
    title: "Show pull requests",
    section: "View",
    keys: "mod+alt+p",
    hint: "The project's pull requests and issues, beside Changes",
    run: () => stage.toggle("pulls"),
  },
  {
    id: "view.pulls-page",
    title: "Open pull requests across projects",
    section: "View",
    hint: "Every project's pull requests and issues, over the conversation",
    run: () => openPullsPage(),
  },
  {
    id: "view.terminal",
    title: "Toggle terminal dock",
    section: "View",
    keys: "mod+j",
    hint: "Open the terminal below the conversation",
    run: () => stage.toggleDock("terminal"),
  },
  {
    id: "terminal.new", title: "New terminal", section: "View", keys: "mod+shift+`",
    when: () => Boolean(terminalStore.get().activeId),
    run: () => {
      const state = terminalStore.get()
      const session = state.sessions.find((s) => s.id === state.activeId)
      if (session) void terminalActions.create(session.cwd, { conversation: session.conversation })
    },
  },
  {
    id: "terminal.split-right", title: "Split terminal right", section: "View", keys: "mod+alt+\\",
    when: () => Boolean(terminalStore.get().activeId),
    run: () => { void terminalActions.split("horizontal") },
  },
  {
    id: "terminal.split-down", title: "Split terminal down", section: "View",
    when: () => Boolean(terminalStore.get().activeId),
    run: () => { void terminalActions.split("vertical") },
  },
  {
    id: "terminal.next-pane", title: "Focus next terminal pane", section: "View", keys: "mod+alt+]",
    when: () => Boolean(document.activeElement?.closest("[data-terminal-panel]")),
    run: () => {
      const state = terminalStore.get()
      const ids = terminalGroupFor(state.groups, state.activeId)?.sessionIds ?? []
      const next = ids[(ids.indexOf(state.activeId ?? "") + 1) % ids.length]
      if (next) terminalActions.activate(next)
    },
  },
  {
    id: "terminal.close", title: "Close terminal pane", section: "View",
    when: () => Boolean(terminalStore.get().activeId),
    run: () => terminalActions.requestClose(),
  },
  {
    id: "view.all-projects",
    title: "Show sessions from every project",
    section: "Workspace",
    hint: "Search and switch across projects",
    run: () => {
      const next = prefsStore.get().railScope === "all" ? "workspace" : "all"
      setPref("railScope", next)
    },
  },
  {
    id: "view.toggle-thinking",
    title: "Toggle reasoning blocks",
    section: "View",
    run: () => togglePref("showThinking"),
  },
  {
    // For reading what a harness wrote behind an answer; it was a switch in Settings › Maintenance.
    id: "view.toggle-originals",
    title: "Toggle originals",
    section: "View",
    hint: "Each answer's records as its harness wrote them, and where Mako continued a turn",
    run: () => togglePref("showOriginals"),
  },
  {
    id: "view.guide",
    title: "What is where",
    section: "View",
    keys: "mod+/",
    hint: "The layout, and every key that does something",
    run: () => window.dispatchEvent(new CustomEvent("mako:guide")),
  },
  {
    id: "view.finish-setup",
    title: "Finish setting up",
    section: "View",
    hint: "Sign in to an agent, open a project, connect GitHub, set it up, get Mako on your phone",
    keywords: "checklist setup onboarding getting started",
    when: () => setupLeftStore.get().left > 0,
    run: showSetupChecklist,
  },
  {
    id: "view.settings",
    title: "Settings",
    section: "View",
    keys: "mod+,",
    run: () => openSettings(),
  },
  {
    // Straight to what's left of each plan and what agents spent, the one place both are read at length.
    id: "view.usage",
    title: "Usage",
    section: "View",
    keys: "mod+u",
    hint: "What's left of each plan, and what agents spent",
    keywords: "limits plan quota left reset spend cost tokens",
    run: () => openSettings("usage"),
  },
  {
    id: "view.project-setup",
    title: "Project setup",
    section: "View",
    hint: "Files, accounts, tools and environments",
    keywords: "drive secrets credentials packages grants environment carry",
    run: openProjectSetup,
  },
  {
    id: "session.improve-mako",
    title: "Improve Mako",
    section: "Session",
    // Hidden in a packaged build, where there is no source tree to point at
    // and no dev server to apply an edit through.
    hint: "Point this session at Mako's own source",
    keywords: "self edit source dogfood hack",
    // Hidden in a packaged build, where there is no source tree to point at
    // and no dev server to apply an edit through.
    when: () => Boolean(store.get().sourceRoot),
    run: async () => {
      const root = store.get().sourceRoot
      if (root) await actions.openWorkspace(root)
    },
  },
  {
    id: "app.reload-interface",
    title: "Reload interface without stopping agents",
    section: "View",
    keys: "mod+r",
    run: reloadInterface,
  },
  {
    id: "app.preview-interface",
    title: "Open shared-host preview window",
    section: "View",
    run: openInterfacePreview,
  },
  {
    id: "app.updates",
    title: "Updates and build information",
    section: "View",
    keywords: "version production installed release local build",
    run: application.openUpdates,
  },
  {
    id: "app.build-update",
    title: "Build a local Mako update",
    section: "View",
    hint: "Build and verify separately; agents keep running",
    when: () => applicationStore.get().installation?.distribution === "local",
    run: () => applicationStore.get().installation?.source ? application.build() : application.openUpdates(),
  },
  {
    id: "app.check-updates",
    title: "Check for Mako updates",
    section: "View",
    when: () => applicationStore.get().installation?.distribution === "signed",
    run: async () => { application.openUpdates(); await updates.check() },
  },
  {
    id: "app.install-update",
    title: "Install prepared Mako update…",
    section: "View",
    hint: "Choose when to install without interrupting agents",
    when: () => applicationStore.get().installation?.local.kind === "ready" || updatesStore.get().status === "ready",
    run: () => application.request("install"),
  },
  {
    id: "app.cancel-update",
    title: "Cancel pending update or restart",
    section: "View",
    when: () => applicationStore.get().lifecycle?.operation.kind === "waiting",
    run: application.cancel,
  },
  {
    id: "app.quit",
    title: "Quit Mako…",
    section: "View",
    keys: "mod+q",
    hint: "Keep agents running, or stop them before quitting",
    run: () => application.request("quit"),
  },
  {
    id: "app.restart",
    title: "Restart Mako",
    section: "Session",
    hint: "Quit and come back on the current build; conversations reopen from their journals",
    keywords: "relaunch reload engine rebuild host",
    run: () => updates.relaunch(),
  },
  {
    id: "view.toggle-theme",
    title: "Toggle light and dark",
    section: "View",
    run: () => setPref("theme", prefsStore.get().theme === "light" ? "dark" : "light"),
  },
]

/**
 * Registers the desk's own commands and installs the single global key
 * listener. One listener for every shortcut in the app: adding a command with
 * a `keys` field is all it takes to make the chord live.
 */
export function useDeskCommands() {
  useEffect(() => {
    const disposers = [registerCommands(DESK_COMMANDS), installBuiltins(), installProjectCommands()]
    return () => disposers.forEach((dispose) => dispose())
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing) return
      if (
        event.target instanceof HTMLElement &&
        event.target.closest("[data-keybinding-capture]")
      ) {
        return
      }
      const mod = event.metaKey || event.ctrlKey

      // ⌘⇧1 shows the chat; ⌘⇧2…⌘⇧9 open the reading surfaces in strip order.
      // ⌘1–9 open the rail's first nine Threads (`AgentThreads`), and ⌃⌘1–5
      // your first five models (Settings › Models). Terminal is a dock with its own ⌘J command. Bound
      // here rather than as nine palette commands nobody would search for.
      // Both `key` and `code` are consulted: `code` is layout-independent,
      // `key` is what synthetic events actually carry. Attached sessions cycle
      // with ⌘⇧[ and ⌘⇧] instead.
      const digit = digitOf(event)
      if (mod && event.shiftKey && !event.altKey && !(event.metaKey && event.ctrlKey) && digit > 0) {
        event.preventDefault()
        if (digit === 1) {
          viewer.showAgent()
          stage.showChat()
          stage.close()
        } else {
          const target = surfaces
            .list()
            .filter((surface) => surface.placement !== "bottom")
            .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))[digit - 2]
          if (target) stage.open(target.id)
        }
        return
      }

      // Unmodified keys belong to whatever the user is typing into.
      if (!mod && !event.altKey && isTypingTarget(event.target)) return

      const overrides = prefsStore.get().keybindings
      for (const command of commands.list()) {
        const keys = keysFor(command, overrides)
        if (!keys || !matchesChord(event, keys)) continue
        if (command.when?.() === false) continue
        event.preventDefault()
        void command.run()
        return
      }
    }

    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [])
}
