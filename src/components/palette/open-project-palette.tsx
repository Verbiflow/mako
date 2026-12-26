import { claimOpen, type Origin } from "@/state/screen-origin"
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react"
import {
  DownloadIcon,
  FileIcon,
  FolderGit2Icon,
  FolderIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  FolderSearchIcon,
  ShieldIcon,
  type LucideIcon,
} from "lucide-react"
import { Eyebrow, Keys, Meter } from "@/components/ui/kit"
import { formatRelative } from "@/lib/format"
import { completionRow, projectRows, type ProjectRow, type ProjectRowIcon } from "@/lib/open-project-rows"
import { projectNameProblem, projectQuery } from "@/lib/project-query"
import { cn } from "@/lib/utils"
import type { FolderBrowse } from "@mako/host/contracts/projects"
import { checkoutHeadsStore, checkoutLabel, followCheckouts } from "@/state/checkout-heads"
import {
  cancelClone,
  chooseCloneFolder,
  chooseInFinder,
  closeProjectPalette,
  cloneDirectory,
  createProject,
  dropClone,
  newFound,
  openLatestThread,
  openPrivacySettings,
  openProject,
  browseFolders,
  scanGuardedFolders,
  startClone,
  useOpenProject,
  useRecentProjects,
  type CloneView,
  type OpenProjectMode,
} from "@/state/open-project"
import { useSession } from "@/state/session"
import { createHook } from "@/state/store"

const useHeads = createHook(checkoutHeadsStore)

interface How {
  meta: boolean
  alt: boolean
}

const ICONS = {
  folder: FolderIcon,
  "folder-git": FolderGit2Icon,
  "folder-open": FolderOpenIcon,
  "folder-plus": FolderPlusIcon,
  "folder-search": FolderSearchIcon,
  download: DownloadIcon,
  file: FileIcon,
  shield: ShieldIcon,
} satisfies Record<ProjectRowIcon, LucideIcon>

/** The palette's field, after a click or a chooser took the focus away. */
function focusField() {
  document.querySelector<HTMLInputElement>("[data-open-project-field]")?.focus()
}

const PLACEHOLDER = {
  open: "Open a project: type a path, paste a GitHub URL, or search",
  clone: "Paste a GitHub URL, or type owner/name",
  create: "Name the new project",
} satisfies Record<OpenProjectMode, string>

/**
 * Open project (⌘O): the one place a project starts. Nothing typed, it lists the folders worked in, the checkouts
 * found on this Mac and the ways to start something new; a path browses folders (Tab goes in, Enter opens); a GitHub
 * address clones; other words find a project by name.
 *
 * Unanimated, as the command palette is: it's opened by keyboard many times a day.
 */
export function OpenProjectPalette() {
  const open = useOpenProject((state) => state.open)
  if (!open) return null
  return <OpenProjectDialog />
}

function OpenProjectDialog() {
  const opened = useOpenProject((state) => state.opened)
  const asked = useOpenProject((state) => state.query)
  const askedMode = useOpenProject((state) => state.mode)
  const found = useOpenProject((state) => state.found)
  const home = useOpenProject((state) => state.home)
  const clones = useOpenProject((state) => state.clones)
  const adopt = useOpenProject((state) => state.adopt)
  const cwd = useSession((state) => state.meta?.cwd)
  const recent = useRecentProjects()
  const heads = useHeads((state) => state.heads)
  const [query, setQuery] = useState(asked)
  const [mode, setMode] = useState<OpenProjectMode>(askedMode)
  const [cursor, setCursor] = useState(0)
  const [shownClone, setShownClone] = useState<string | undefined>()
  const [creating, setCreating] = useState<{ path: string; error?: string } | undefined>()
  const [browse, setBrowse] = useState<{ text: string; result: FolderBrowse } | undefined>()
  const listRef = useRef<HTMLDivElement>(null)

  // Asked to open again while open (⌘O, or ⌘K handing a path over): take what it was asked with.
  const [lastOpened, setLastOpened] = useState(opened)
  if (lastOpened !== opened) {
    setLastOpened(opened)
    setQuery(asked)
    setMode(askedMode)
    setCursor(0)
  }
  const [lastQuery, setLastQuery] = useState(query)
  if (lastQuery !== query) {
    setLastQuery(query)
    setCursor(0)
    setCreating(undefined)
  }

  const parsed = useMemo(() => projectQuery(query), [query])
  const into = cloneDirectory(recent)
  const fresh = useMemo(() => newFound(found?.checkouts ?? [], recent), [found, recent])

  // The path whose folders are listed: what's typed; for a repository, where its clone would go; for a new project, its folder.
  const name = query.trim()
  const lookup =
    parsed.kind === "path" ? parsed.text
      : parsed.kind === "repository" && into ? `${into}/${parsed.repository.name}`
        : mode === "create" && into && name && !projectNameProblem(name) ? `${into}/${name}`
          : undefined
  useEffect(() => {
    if (!lookup) return
    let current = true
    const timer = setTimeout(() => {
      void browseFolders(lookup, cwd).then((result) => {
        if (current && result) setBrowse({ text: lookup, result })
      })
    }, 60)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [lookup, cwd])
  const listing = browse && browse.text === lookup ? browse.result : undefined

  // Branches for the rows that name one.
  const shownPaths = useMemo(() => recent.slice(0, 24).map((each) => each.path), [recent])
  useEffect(() => followCheckouts(shownPaths), [shownPaths])

  const clone: CloneView | undefined = shownClone ? clones[shownClone] : undefined

  // Built each render: a few dozen rows, read from what the hooks above hold.
  const rows = projectRows({
    query,
    parsed,
    mode,
    recent,
    fresh,
    found,
    home,
    into,
    listing,
    clone,
    creating,
    adopt,
    branch: (path) => checkoutLabel(heads[path]),
    when: formatRelative,
  })

  const selectable = rows.filter((row) => row.action)
  const selected = selectable[Math.min(cursor, Math.max(selectable.length - 1, 0))]

  function toMode(next: OpenProjectMode) {
    setMode(next)
    setQuery("")
    focusField()
  }

  async function begin(by: Origin, repository: string, folder: string) {
    const id = await startClone(by, repository, folder)
    setShownClone(id)
  }

  async function cloneElsewhere(repository: string) {
    const by = claimOpen()
    const folder = await chooseCloneFolder()
    if (folder) await begin(by, repository, folder)
    focusField()
  }

  async function make(by: Origin, path: string, git: boolean) {
    setCreating({ path })
    const error = await createProject(by, path, git)
    if (error) setCreating({ path, error })
  }

  async function createElsewhere(project: string) {
    const by = claimOpen()
    const folder = await chooseCloneFolder()
    if (folder) await make(by, `${folder}/${project}`, true)
  }

  /** A row chosen: Enter or a click, ⌘ or ⌥ held as `how` says. */
  function run({ action }: ProjectRow, how: How) {
    if (!action) return
    switch (action.kind) {
      case "open":
        return void openProject(claimOpen(), action.path)
      case "recent":
        return how.meta ? openLatestThread(action.project) : void openProject(claimOpen(), action.project.path)
      case "mode":
        return toMode(action.mode)
      case "finder":
        return chooseInFinder()
      case "clone":
        return how.alt ? void cloneElsewhere(action.repository) : void begin(claimOpen(), action.repository, action.into)
      case "clone-elsewhere":
        return void cloneElsewhere(action.repository)
      case "retry-clone":
        dropClone(action.id)
        return action.signIn ? void begin(claimOpen(), action.repository, action.into) : void cloneElsewhere(action.repository)
      case "make":
        return how.alt && action.name ? void createElsewhere(action.name) : void make(claimOpen(), action.path, action.git)
      case "privacy":
        return openPrivacySettings()
      case "scan-guarded":
        return scanGuardedFolders()
    }
  }

  const move = (delta: number) => {
    if (!selectable.length) return
    const at = Math.min(cursor, selectable.length - 1)
    const next = (at + delta + selectable.length) % selectable.length
    setCursor(next)
    const id = selectable[next]?.id
    if (id) listRef.current?.querySelector(`[data-row-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest" })
  }

  const onKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      if (clone?.state.kind === "cloning") {
        cancelClone(clone.id)
        dropClone(clone.id)
        setShownClone(undefined)
        return
      }
      if (clone) {
        dropClone(clone.id)
        setShownClone(undefined)
        return
      }
      if (mode !== "open") return toMode("open")
      closeProjectPalette()
      return
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault()
      move(event.key === "ArrowDown" ? 1 : -1)
      return
    }
    if (event.key === "Tab" && parsed.kind === "path") {
      event.preventDefault()
      const target = completionRow(rows, selected)
      if (target?.complete) setQuery(target.complete)
      return
    }
    if ((event.key === "o" || event.key === "O") && (event.metaKey || event.ctrlKey) && event.shiftKey) {
      event.preventDefault()
      event.stopPropagation()
      chooseInFinder(parsed.kind === "path" && listing?.exact.kind === "folder" ? listing.exact.path : listing?.folder)
      return
    }
    if (event.key === "Enter") {
      event.preventDefault()
      if (selected) run(selected, { meta: event.metaKey || event.ctrlKey, alt: event.altKey })
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Open project"
      data-open-project
      className="fixed inset-0 z-50 flex items-start justify-center bg-background/55 pt-[14vh] backdrop-blur-[2px]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closeProjectPalette()
      }}
    >
      <div onKeyDown={onKeyDown} className="overlay-panel w-full max-w-dialog overflow-hidden">
        <div className="flex h-11 items-center gap-2.5 px-3.5">
          {mode === "clone" ? <DownloadIcon className="size-3.5 shrink-0 text-faint" aria-hidden /> : mode === "create" ? <FolderPlusIcon className="size-3.5 shrink-0 text-faint" aria-hidden /> : <FolderOpenIcon className="size-3.5 shrink-0 text-faint" aria-hidden />}
          <input
            autoFocus
            data-open-project-field
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={PLACEHOLDER[mode]}
            aria-label={PLACEHOLDER[mode]}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            className="h-full min-w-0 flex-1 bg-transparent text-ui placeholder:text-faint focus:outline-none"
          />
          {mode !== "open" ? (
            <button type="button" onClick={() => toMode("open")} className="pressable flex shrink-0 items-center gap-1.5 text-label text-faint hover:text-foreground">
              All projects <Keys keys={["Esc"]} />
            </button>
          ) : null}
        </div>
        <div ref={listRef} className="max-h-[min(32rem,62vh)] overflow-y-auto overscroll-contain p-1.5" data-open-project-rows>
          {rows.map((row, index) => {
            const header = row.section !== rows[index - 1]?.section ? row.section : null
            const isSelected = row === selected
            const Icon = ICONS[row.icon]
            return (
              <div key={row.id}>
                {header ? <Eyebrow className="px-1.5 pt-2 pb-1">{header}</Eyebrow> : null}
                <div
                  role={row.action ? "button" : undefined}
                  tabIndex={-1}
                  data-row-id={row.id}
                  data-selected={isSelected || undefined}
                  onMouseMove={() => {
                    const at = selectable.indexOf(row)
                    if (at >= 0 && at !== cursor) setCursor(at)
                  }}
                  onClick={(event) => {
                    run(row, { meta: event.metaKey || event.ctrlKey, alt: event.altKey })
                    focusField()
                  }}
                  className={cn(
                    "flex w-full items-center gap-2.5 px-2 text-left",
                    row.wrap ? "py-2" : "h-8",
                    row.action ? "cursor-default" : "text-faint",
                    isSelected && "bg-fill-selected"
                  )}
                >
                  <Icon className={cn("size-3.5 shrink-0", isSelected ? "text-foreground/80" : "text-faint", row.wrap && "self-start mt-0.5")} aria-hidden />
                  <span className={cn("flex min-w-0 flex-1 items-baseline gap-2", row.wrap && "flex-col gap-0.5")}>
                    <span className={cn("text-ui", row.wrap ? "w-full leading-snug" : "shrink-0 truncate max-w-[60%]", row.action || row.progress !== undefined ? "text-foreground" : "text-faint")}>{row.title}</span>
                    {row.progress !== undefined ? (
                      // A clone under way: Git's step and how far along, under the line that says what's cloning.
                      <span className="flex w-full items-center gap-2.5 pt-1">
                        <Meter value={Math.max(row.progress ?? 0, 2) / 100} className="flex-1" />
                        <span className="tabular shrink-0 text-label text-faint">{[row.detail, row.progress === null ? undefined : `${row.progress}%`].filter(Boolean).join(" · ")}</span>
                      </span>
                    ) : row.detail ? <span className="min-w-0 truncate text-label text-faint">{row.detail}</span> : null}
                  </span>
                  {row.badge ? <span className="shrink-0 text-label text-faint">{row.badge}</span> : null}
                  {row.keys && (isSelected || !row.keysLabel || row.progress !== undefined) ? (
                    <span className="flex shrink-0 items-center gap-1.5 text-label text-faint">
                      {row.keysLabel ? <span>{row.keysLabel}</span> : null}
                      <Keys keys={row.keys} />
                    </span>
                  ) : null}
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
