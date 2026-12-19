import { useEffect, useMemo, useState } from "react"
import { threadName } from "@mako/host/contracts/thread-names"
import { formatChord, keysFor, useCommands, type DeskCommand } from "@/extend/commands"
import { workspaceName } from "@/lib/format"
import { harnessLabel } from "@/lib/harness-label"
import type { ThreadRef } from "@/lib/types"
import { listedAsThread } from "@mako/host/contracts/thread-list"
import type { PullRequestListing } from "@mako/host/contracts/pull-request-search"
import { PROJECT_SETTINGS_COMMAND } from "@/desk/project-commands"
import { actions, useSession } from "@/state/session"
import { modelKey, noteModelUse, usePrefs } from "@/state/prefs"
import { threads, threadsStore, threadStatus, useThreads } from "@/state/threads"
import { railAcpStore, useRailAcp } from "@/state/acp-state"
import { selectAcpPresence, type AcpPresence } from "@/state/acp-presence"
import { threadTitle, useThreadTitleLookup } from "@/state/thread-titles"
import { archivedLive, archivedThread, useThreadArchives } from "@/state/thread-lifecycle"
import { recentProjects } from "@/state/open-project"
import { useRailRanks } from "@/state/rail-ranks"
import { useChatFolders } from "@/state/chat-folders"
import { openProjectSettings } from "@/state/project-settings"
import { settingsItems, type SettingsEntry } from "@/components/palette/settings-items"
import { useAutomations } from "@/state/automations"
import { showAutomation } from "@/state/automations-view"
import { inboxModel, openInboxItem, useInbox, sameItems, type InboxAsk } from "@/state/inbox"
import { openConversation } from "@/state/window-routes"
import { remoteProjectName } from "@/lib/thread-folders"
import { foldThreads, type FoldRow } from "@/lib/thread-fold"
import { currentThreadTabs, railRowTimes } from "@/state/thread-sessions"
import { openInPane } from "@/state/session-panes"
import { desktop } from "@/state/desktop"
import { fieldsOf, type GlyphName, type PaletteIcon, type PaletteItem } from "@/components/palette/palette-search"
import type { ThreadIndexHit } from "@mako/host/contracts/thread-index"
import { openIndexedThread, useThreadIndexSearch } from "@/state/thread-index"

/**
 * Where the palette's rows come from: the desk's commands, models and the agent's own commands; every Thread and Fin
 * in the catalog; what needs the person; the projects; the automations; Settings' sections. Each is a hook that
 * builds its rows only while the palette is open (`open`), and keeps a row object while what it's made of is the same
 * object, so a catalog of 5,000 Threads that changes one row rebuilds one row.
 */

/** Offered with nothing typed, in this order, before what the person has used most. */
const SUGGESTED = ["session.new", "apex.new", "workspace.open", "model.pick", "view.search", "attention.next", "view.automations", "view.settings", "view.toggle-rail", "view.toggle-companion"]

const COMMAND_GLYPH = new Map<string, GlyphName>([
  ["session.new", "new"],
  ["session.new-chat", "new"],
  ["apex.new", "new"],
  ["attention.next", "inbox"],
  ["view.automations", "automation"],
  ["model.pick", "model"],
])

export function commandItems(list: readonly DeskCommand[], keybindings: Readonly<Record<string, string>>): PaletteItem[] {
  const items: PaletteItem[] = []
  for (const command of list) {
    if (command.when?.() === false) continue
    if (command.id === "view.command-palette") continue
    const projectSettings = command.id.startsWith(PROJECT_SETTINGS_COMMAND)
    const setting = projectSettings || command.id === "view.settings" || command.id === "view.settings-file" || command.id === "view.usage"
    const suggested = SUGGESTED.indexOf(command.id)
    items.push({
      id: `command:${command.id}`,
      group: setting ? "settings" : "actions",
      title: command.title,
      fields: fieldsOf(command.title, command.keywords, command.hint),
      primary: 1,
      meta: command.hint,
      keys: formatChord(keysFor(command, keybindings)),
      icon: { kind: "glyph", name: COMMAND_GLYPH.get(command.id) ?? (setting ? "setting" : "action") },
      ...(suggested >= 0 && { suggested }),
      ...(projectSettings && { queryOnly: true, project: command.id.slice(PROJECT_SETTINGS_COMMAND.length) }),
      ...(command.id === "model.pick" && { scope: { kind: "models" as const } }),
      verb: command.id === "model.pick" ? "Choose" : "Run",
      run: () => void command.run(),
    })
  }
  return items
}

/** The desk's commands, and the agent's own `/` commands. */
export function useCommandItems(open: boolean): PaletteItem[] {
  const list = useCommands()
  const keybindings = usePrefs((prefs) => prefs.keybindings)
  const agentCommands = useSession((state) => state.capabilities.commands)
  return useMemo(() => {
    if (!open) return []
    const items = commandItems(list, keybindings)
    for (const command of agentCommands) {
      items.push({
        id: `agent:${command.name}`,
        group: "agent",
        title: `/${command.name}`,
        fields: fieldsOf(command.name, command.description),
        primary: 1,
        meta: command.description,
        icon: { kind: "glyph", name: "agent" },
        queryOnly: true,
        verb: "Run",
        run: () => void actions.runCommand(command.name),
      })
    }
    return items
  }, [open, list, keybindings, agentCommands])
}

/** Every authenticated model: favourites, then recent, then the rest; listed for a query or in Switch model. */
export function useModelItems(open: boolean): PaletteItem[] {
  const models = useSession((state) => state.models)
  const active = useSession((state) => state.meta?.model)
  const favorites = usePrefs((prefs) => prefs.favoriteModels)
  const recent = usePrefs((prefs) => prefs.recentModels)
  return useMemo(() => {
    if (!open) return []
    return models.map((model, index): PaletteItem => {
      const key = modelKey(model.provider, model.id)
      const current = active?.provider === model.provider && active.id === model.id
      const favorite = favorites.indexOf(key)
      const used = recent.indexOf(key)
      return {
        id: `model:${key}`,
        group: "models",
        title: model.name,
        fields: fieldsOf(model.name, model.id, model.provider),
        primary: 2,
        meta: [harnessLabel(model.provider), current ? "current" : favorite >= 0 ? "favourite" : undefined].filter(Boolean).join(" · "),
        icon: { kind: "glyph", name: "model" },
        queryOnly: true,
        suggested: favorite >= 0 ? favorite : used >= 0 ? 100 + used : 1000 + index,
        verb: "Switch",
        run: () => {
          noteModelUse(key)
          void actions.setModel(model.provider, model.id)
        },
      }
    })
  }, [open, models, active, favorites, recent])
}

type ThreadStatusKind = ReturnType<typeof threadStatus>["kind"]

function markState(kind: ThreadStatusKind, unread: boolean): Extract<PaletteIcon, { kind: "thread" }>["state"] {
  if (kind === "needs-permission") return "needs"
  if (kind === "working" || kind === "background" || kind === "external-active") return "working"
  if (kind === "failed") return "failed"
  if (kind === "review" && unread) return "unread"
  return "idle"
}

const URGENCY = { needs: 0, working: 1, failed: 2, unread: 3, idle: 4 } satisfies Record<Extract<PaletteIcon, { kind: "thread" }>["state"], number>

function timeOf(ref: ThreadRef): number | undefined {
  const at = Date.parse(ref.updatedAt ?? ref.startedAt ?? "")
  return Number.isFinite(at) ? at : undefined
}

/** Opens a Thread's Session beside the one on screen, when the window has panes; else as Enter does. */
function openBeside(ref: ThreadRef): void {
  const thread = ref.threadId
  const tab = thread ? currentThreadTabs(thread).find((candidate) => candidate.kind === "session" && (candidate.id === ref.sessionId || candidate.ref?.path === ref.path)) : undefined
  if (thread && tab && openInPane(tab, thread, "right")) return
  void threads.view(ref)
}

const rowCache = new WeakMap<ThreadRef, { archived: boolean; named: string | undefined; apexTitle: string | undefined; item: PaletteItem }>()

/**
 * The catalog's Threads, one row a Thread (its newest Session stands for it), and its Fins, each under its Apex.
 * Archived Threads are found by a query, saying so, and never offered with nothing typed. A row's status is read
 * only for the newest 60, which are what the Recent list can show.
 */
export function catalogItems(refs: readonly ThreadRef[], archives: ReadonlySet<string>, name = threadTitle, live: readonly AcpPresence[] = []): PaletteItem[] {
  // A Session's own title stays searchable after the Thread gets a name. Opening the palette
  // reads only the rail's local indexes, even for a Thread whose device is asleep.
  const remoteRows = live.filter((row) => row.elsewhere && row.threadId)
  const rows: FoldRow[] = [
    ...refs.map((ref): FoldRow => ({ kind: "native", key: ref.path, ref })),
    ...remoteRows.map((presence): FoldRow => ({ kind: "live", key: presence.key, presence })),
  ]
  const fold = foldThreads(rows, {}, {})
  const clocks = railRowTimes(railAcpStore.get(), refs, remoteRows, {}, new Set(), fold)
  const folded = new Map([...fold.byLead.values()].map((row) => [row.thread, row]))
  const time = (id: string, key: string) => clocks.get(folded.get(id)?.lead ?? key)?.at
  const aliases = (id: string, item: PaletteItem) => {
    const group = folded.get(id)
    if (!group) return item
    const titles = new Set(group.members.map((member) => member.kind === "live" ? member.presence.title : member.ref.title))
    for (const field of item.fields) titles.delete(field.text)
    return { ...item, fields: [...item.fields, ...fieldsOf(...titles)] }
  }
  const newest = new Map<string, ThreadRef>()
  for (const ref of refs) {
    const key = ref.threadId ?? ref.path
    const held = newest.get(key)
    if (!held || (ref.updatedAt ?? "") > (held.updatedAt ?? "")) newest.set(key, ref)
  }
  const parentTitle = (thread: string) => {
    const ref = newest.get(thread)
    return ref && listedAsThread(ref) ? name(thread, ref.path) ?? ref.title : name(thread)
  }
  const shown = [...newest.values()].filter((ref) => ref.nativeAgent?.kind !== "internal-review" && !ref.childOf)
  shown.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""))
  const state = threadsStore.get()
  const items = shown.map((ref, index): PaletteItem => {
    const fin = ref.parent !== undefined
    const apexTitle = ref.parent ? parentTitle(ref.parent.thread) : undefined
    const archived = archivedThread(ref, archives)
    const held = rowCache.get(ref)
    let item: PaletteItem
    const named = name(ref.threadId, ref.path)
    if (held && held.archived === archived && held.apexTitle === apexTitle && held.named === named) item = held.item
    else {
      const title = named ?? threadName(undefined, ref, harnessLabel)
      const project = ref.workspace ?? ref.cwd
      const projectName = project ? workspaceName(project) : undefined
      const agent = harnessLabel(ref.harness)
      item = {
        id: `thread:${ref.threadId ?? ref.path}`,
        group: fin ? "fins" : "threads",
        title,
        fields: fieldsOf(title, projectName, agent, ref.model, ref.threadId, ref.title !== title ? ref.title : undefined),
        primary: 1,
        meta: [fin ? (apexTitle ? `Fin of ${apexTitle}` : "Fin") : projectName, agent, archived ? "archived" : undefined].filter(Boolean).join(" · "),
        at: timeOf(ref),
        icon: fin ? { kind: "fin", harness: ref.harness, state: "idle" } : { kind: "thread", harness: ref.harness, state: "idle" },
        ...(project && { project }),
        ...(archived && { queryOnly: true }),
        alternate: { label: "Open beside", run: () => openBeside(ref) },
        run: () => void threads.view(ref),
      }
      rowCache.set(ref, { archived, named, apexTitle, item })
    }
    const at = time(ref.threadId ?? ref.path, ref.path)
    if (at !== undefined && item.at !== at) item = { ...item, at }
    if (ref.threadId) item = aliases(ref.threadId, item)
    if (index >= 60 || archived) return item
    // The newest rows wear their state, read now: what Recent orders by.
    const status = threadStatus(ref, state)
    const mark = markState(status.kind, status.kind === "review" && status.unread)
    if (mark === "idle") return item
    return { ...item, icon: { kind: fin ? "fin" : "thread", harness: ref.harness, state: mark }, urgency: URGENCY[mark] }
  })
  // Other devices have no local catalog file. Open their listed conversation by identity, just as the rail does.
  const remote = new Map<string, AcpPresence>()
  const moved = (row: AcpPresence) => row.promptedAt ?? row.movedAt ?? row.createdAt
  for (const row of remoteRows) {
    const id = row.threadId
    if (!id || newest.has(id)) continue
    const previous = remote.get(id)
    if (!previous || moved(row) > moved(previous)) remote.set(id, row)
  }
  for (const [id, row] of remote) {
    const listed = listedThreadItem({
      id, at: time(id, row.key) ?? moved(row), title: name(id) ?? threadName(row.threadTitle, row, harnessLabel),
      harness: row.harness, agents: harnessLabel(row.harness), where: row.elsewhere,
      project: remoteProjectName(row), sessionTitle: row.title, offline: row.quietSince !== undefined, archived: archivedLive(row, archives),
      standing: row.status === "needs-permission" ? "waiting" : row.status === "failed" ? "failed" : row.status === "ready" ? "idle" : "working",
      apex: row.apex ? parentTitle(row.apex) ?? "Apex" : undefined,
      open: () => openConversation(row),
    })
    items.push(aliases(id, listed))
  }
  return items
}

/** The catalog's Threads and Fins, while the palette is open. */
export function useCatalogItems(open: boolean): PaletteItem[] {
  const refs = useThreads((state) => state.threads)
  const archives = useThreadArchives((state) => state.keys)
  const name = useThreadTitleLookup()
  const live = useRailAcp((state) => open ? selectAcpPresence(state) : undefined)
  return useMemo(() => (open ? catalogItems(refs, archives, name, live) : []), [open, refs, archives, name, live])
}

/** A Thread from the index, for a query: its name, then the words of it that matched, which it's found by too. */
export function indexedThreadItem(hit: ThreadIndexHit): PaletteItem {
  const title = hit.title ?? "Untitled Thread"
  const where = hit.state === "remote" ? "another device" : hit.folder ? workspaceName(hit.folder) : undefined
  return {
    id: `thread:${hit.thread}`,
    group: hit.parent ? "fins" : "threads",
    title,
    fields: fieldsOf(title, where, hit.snippet, hit.thread),
    primary: 1,
    meta: [where, hit.harness ? harnessLabel(hit.harness) : undefined, hit.snippet].filter(Boolean).join(" · "),
    at: hit.activityAt,
    icon: hit.parent ? { kind: "fin", harness: hit.harness ?? "codex", state: "idle" } : { kind: "thread", harness: hit.harness ?? "codex", state: "idle" },
    queryOnly: true,
    run: () => void openIndexedThread(hit),
  }
}

/**
 * The index's Threads for what's typed, past the rail's list and by what was said in them: those the window lists
 * stay the catalog's rows (`listed`), which know their status.
 */
export function useIndexItems(open: boolean, term: string, listed: readonly PaletteItem[]): PaletteItem[] {
  const answer = useThreadIndexSearch(open && term.length >= 2 ? term : "", { limit: 40 })
  return useMemo(() => {
    if (!answer.hits.length) return []
    const known = new Set(listed.map((item) => item.id))
    return answer.hits.map(indexedThreadItem).filter((item) => !known.has(item.id))
  }, [answer, listed])
}

/** What waits on the person, as the Inbox lists it: each opens where it's answered. */
export function useNeedsItems(open: boolean): PaletteItem[] {
  const asks = useInbox((model) => model.asks, sameItems)
  return useMemo(() => (open ? asks.map(askItem) : []), [open, asks])
}

function askItem(ask: InboxAsk): PaletteItem {
  return {
    id: `ask:${ask.key}`,
    group: "needs",
    title: ask.title,
    fields: fieldsOf(ask.title, ask.question),
    primary: 1,
    meta: ask.question,
    at: ask.since,
    icon: { kind: ask.kind === "fin" ? "fin" : "thread", harness: ask.harness, state: "needs" },
    verb: "Answer",
    run: () => openInboxItem(ask),
  }
}

/** For tests and the timing check: the Inbox's asks now. */
export function needsItems(): PaletteItem[] {
  return inboxModel().asks.map(askItem)
}

/** Every project with a Thread, newest work first: Enter starts a Thread there; Tab looks inside. */
export function useProjectItems(open: boolean): PaletteItem[] {
  // Read from the stores and ranked only while open: closed, a catalog change costs the palette nothing.
  const refs = useThreads((state) => state.threads)
  const kept = useRailRanks((state) => state.folders)
  const chatRoot = useChatFolders((state) => state.root)
  return useMemo(
    () =>
      open
        ? recentProjects(refs, kept, chatRoot).map((project, index): PaletteItem => ({
            id: `project:${project.path}`,
            group: "projects",
            title: project.name,
            fields: fieldsOf(project.name, project.path),
            primary: 1,
            meta: project.path.replace(/^\/(?:Users|home)\/[^/]+(?=\/)/, "~"),
            at: project.at,
            icon: { kind: "project", name: project.name, path: project.path },
            project: project.path,
            scope: { kind: "project", path: project.path, name: project.name },
            suggested: index,
            verb: "New Thread",
            alternate: { label: "Project settings", run: () => openProjectSettings(project.path) },
            run: () => void actions.newConversationIn(project.path),
          }))
        : [],
    [open, refs, kept, chatRoot]
  )
}

/** The automations the host keeps, each opening its page. */
export function useAutomationItems(open: boolean): PaletteItem[] {
  const projects = useAutomations((state) => state.projects)
  return useMemo(() => {
    if (!open) return []
    return projects.flatMap((reading) =>
      reading.automations.map((view): PaletteItem => {
        const name = view.definition.name
        const projectName = workspaceName(view.project)
        const at = view.lastRun ? view.lastRun.at : Number.NaN
        return {
          id: `automation:${view.project}#${view.definition.id}`,
          group: "automations",
          title: name,
          fields: fieldsOf(name, view.definition.id, projectName),
          primary: 2,
          meta: [projectName, view.standing === "on" ? undefined : view.standing].filter(Boolean).join(" · "),
          ...(Number.isFinite(at) && { at }),
          icon: { kind: "glyph", name: "automation" },
          project: view.project,
          run: () => showAutomation(view.project, view.definition.id),
        }
      })
    )
  }, [open, projects])
}


/**
 * Settings' sections and what each is found by ("theme" finds Appearance), read from Settings' own list through
 * `load`, which the window that mounts the palette passes with its Settings' code (the desktop's loads when idle,
 * `app-shell.tsx`), so the palette neither waits on it nor carries one window's Settings into another's bundle.
 */
export function useSettingsItems(open: boolean, load: (() => Promise<readonly SettingsEntry[]>) | undefined): PaletteItem[] {
  const [sections, setSections] = useState<readonly SettingsEntry[] | null>(null)
  useEffect(() => {
    if (!open || sections || !load) return
    let current = true
    void load().then((loaded) => {
      if (current) setSections(loaded)
    }, () => undefined)
    return () => {
      current = false
    }
  }, [open, sections, load])
  // A section with a command of its own (`view.usage`, ⌘U) is found by that command, its key beside it, not twice.
  const list = useCommands()
  return useMemo(() => {
    if (!open || !sections) return []
    const own = new Set(list.map((command) => command.id))
    return settingsItems(sections, (section) => own.has(`view.${section.id}`))
  }, [open, sections, list])
}

/** A laptop browser's Threads (`WebThread`, folded from the account's list), as the palette's rows. */
export interface ListedThread {
  id: string
  title: string
  project?: string
  harness?: string
  agents: string
  where?: string
  sessionTitle?: string
  offline?: boolean
  at: number
  standing: "waiting" | "failed" | "working" | "moving" | "idle"
  archived: boolean
  apex?: string
  open: () => void
}

const LISTED_STATE = { waiting: "needs", working: "working", moving: "working", failed: "failed", idle: "idle" } as const

export function listedThreadItems(listed: readonly ListedThread[]): PaletteItem[] {
  return listed.map(listedThreadItem)
}

function listedThreadItem(thread: ListedThread): PaletteItem {
  const state = LISTED_STATE[thread.standing]
  return {
    id: `thread:${thread.id}`,
    group: thread.apex ? "fins" : "threads",
    title: thread.title,
    fields: fieldsOf(thread.title, thread.project, thread.agents, thread.where, thread.id, thread.sessionTitle !== thread.title ? thread.sessionTitle : undefined),
    primary: 1,
    meta: [thread.apex ? `Fin of ${thread.apex}` : thread.project, thread.agents, thread.where, thread.offline ? "offline" : undefined, thread.archived ? "archived" : undefined].filter(Boolean).join(" · "),
    at: thread.at,
    icon: thread.apex ? { kind: "fin", harness: thread.harness, state } : { kind: "thread", harness: thread.harness, state },
    urgency: URGENCY[state],
    ...(thread.archived && { queryOnly: true }),
    run: thread.open,
  }
}

/** A pull request as a row: opens on GitHub. */
export function pullItem(pull: PullRequestListing, repository: string | undefined): PaletteItem {
  const at = Date.parse(pull.updatedAt ?? "")
  const name = repository?.split("/").at(-1)
  return {
    id: `pull:${repository ?? ""}#${pull.number}`,
    group: "pulls",
    title: pull.title,
    fields: fieldsOf(pull.title, `#${pull.number}`, String(pull.number), name ? `${name}#${pull.number}` : undefined, pull.head, pull.author),
    primary: 4,
    meta: [`#${pull.number}`, pull.draft ? "draft" : pull.state === "open" ? undefined : pull.state, pull.author, pull.head].filter(Boolean).join(" · "),
    ...(Number.isFinite(at) && { at }),
    icon: { kind: "glyph", name: pull.state === "merged" ? "pull-merged" : pull.state === "closed" ? "pull-closed" : "pull" },
    verb: "Open on GitHub",
    alternate: { label: "Copy link", run: () => void navigator.clipboard?.writeText(pull.url) },
    run: () => void desktop.openUrl(pull.url),
  }
}
