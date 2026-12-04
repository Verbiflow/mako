import { useMemo, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { ArrowDownIcon, ArrowUpIcon, CheckIcon, ChevronRightIcon, ChevronsDownUpIcon, ChevronsUpDownIcon, FolderIcon, FolderPlusIcon, MoreHorizontalIcon, PencilLineIcon, Trash2Icon } from "lucide-react"
import { APEX_SORTS, arrangeApexes, type ApexFolder, type ApexSort } from "@mako/host/contracts/apex-places"
import { ApexAvatar } from "@/components/rail/apex-avatar"
import { useApexDrag } from "@/components/rail/apex-drag"
import { ApexTile } from "@/components/rail/apex-tile"
import { useFoldAway } from "@/components/rail/use-fold-away"
import { ApexMark } from "@/components/ui/apex-mark"
import { ContextMenu, ContextMenuContent, ContextMenuTrigger, Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from "@/components/ui/menu"
import type { FoldedThread } from "@/lib/thread-fold"
import type { ThreadRef } from "@/lib/types"
import { cn } from "@/lib/utils"
import { useRailAcp } from "@/state/acp-state"
import { apexFolderEditStore, deleteApexFolderById, foldApexFolderById, moveApexFolderBy, newApexFolder, renameApexFolderTo, sortApexesBy, useApexFolderEdit } from "@/state/apex-places"
import { openPromoteFolder, useApexes, usePromoteOffered } from "@/state/apexes"
import { threadAsking } from "@/state/fin-rollup"
import { usePrefs } from "@/state/prefs"

/** An Apex as the rail's Apexes list it: its Thread, when it was last worked and began, and its row. */
export interface ApexSlotRow {
  key: string
  thread: string
  at: string
  created: number
  /** An Apex the person made; a Thread filed in a folder before it is only its row, never a tile. */
  made: boolean
  /** Its catalog row, for a pinned Apex's tile; a conversation's row has none and isn't pinned. */
  tileRef: ThreadRef | undefined
}

const SORT_WORDS = { manual: "Manual", updated: "Updated", created: "Created" } satisfies Record<ApexSort, string>

/**
 * The Apexes section of the rail's Apexes & Threads (and Show Fins): pinned Apexes as a grid of tiles at its
 * top, then the person's folders, then the Apexes in none, each list in the sort chosen in the header's `⋯`. A pinned
 * Apex leaves its list for the grid and goes back to it, in its folder, once unpinned.
 */
export function ApexSection<Row extends ApexSlotRow>({ rows, fold, row }: {
  rows: readonly Row[]
  fold: { byLead: ReadonlyMap<string, FoldedThread> }
  row: (row: Row) => ReactNode
}) {
  const pinned = usePrefs((prefs) => prefs.pinnedThreads)
  const places = usePrefs((prefs) => prefs.railApexes)
  const { tiles, arranged } = useMemo(() => {
    const at = new Map(pinned.map((path, index) => [path, index]))
    const tiles = rows.filter((each) => each.made && each.tileRef && at.has(each.key)).sort((left, right) => at.get(left.key)! - at.get(right.key)!)
    const listed = tiles.length ? rows.filter((each) => !tiles.includes(each)) : rows
    return { tiles, arranged: arrangeApexes(listed, places) }
  }, [rows, pinned, places])
  const dragged = useApexDrag((state) => state.drag?.thread)
  const slot = (each: Row, folder: string) => (
    <div key={each.key} data-apex-slot={each.thread} data-apex-in={folder} className={cn("transition-opacity duration-150", dragged === each.thread && "opacity-35")}>{row(each)}</div>
  )
  return (
    <div data-apex-places>
      {tiles.length ? (
        <div data-apex-tiles className="grid grid-cols-[repeat(auto-fill,minmax(76px,1fr))] pb-1">
          {tiles.map((each) => <ApexTile key={each.key} threadRef={each.tileRef!} folded={fold.byLead.get(each.key)} />)}
        </div>
      ) : null}
      {arranged.folders.map(({ folder, rows: inside }, index) => (
        <ApexFolderSection key={folder.id} folder={folder} threads={inside.map((each) => each.thread).join("\n")} first={index === 0} last={index === arranged.folders.length - 1}>
          {inside.map((each) => slot(each, folder.id))}
        </ApexFolderSection>
      ))}
      {arranged.loose.map((each) => slot(each, ""))}
      <ApexDragLayer />
    </div>
  )
}

/** The Apexes header's `⋯`: New folder, and how the Apexes are ordered. */
export function ApexesMenu() {
  const sort = usePrefs((prefs) => prefs.railApexes.sort)
  return (
    <Menu modal={false}>
      <MenuTrigger asChild>
        <button type="button" aria-label="Apexes options" title="Apexes options" data-apexes-options className="pressable flex size-6 items-center justify-center text-faint transition-colors duration-100 hover:bg-fill-hover hover:text-foreground data-[state=open]:bg-fill-hover data-[state=open]:text-foreground">
          <MoreHorizontalIcon className="size-3.5" />
        </button>
      </MenuTrigger>
      {/* A new folder's name takes focus once the menu has gone, not the button that opened it. */}
      <MenuContent align="end" sideOffset={4} className="min-w-48" onCloseAutoFocus={(event) => { if (apexFolderEditStore.get().editing) event.preventDefault() }}>
        <MenuItem data-apexes-action="new-folder" onSelect={newApexFolder}>
          <FolderPlusIcon className="size-3.5" />New folder
        </MenuItem>
        <MenuSeparator />
        <MenuLabel>Sort</MenuLabel>
        {APEX_SORTS.map((value) => (
          <MenuItem key={value} role="menuitemradio" aria-checked={sort === value} data-apexes-sort={value} onSelect={() => sortApexesBy(value)} className={cn(sort === value && "bg-fill-selected data-[highlighted]:bg-fill-selected")}>
            <span className="min-w-0 flex-1">{SORT_WORDS[value]}</span>
            {sort === value ? <CheckIcon aria-hidden className="size-3.5 text-foreground" /> : <span className="size-3.5" />}
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  )
}

/** The folder's glyph, which gives way to the fold's chevron under the pointer, as a project's avatar does. */
const MARK_HIDES = "transition-opacity duration-100 group-hover/folder:opacity-0 group-focus-visible/folder:opacity-0 [.rail-folder:has(:focus-visible)_&]:opacity-0"
const ACTIONS = "pointer-events-none absolute inset-y-0 right-0 flex items-center pl-4 pr-0.5 opacity-0 transition-opacity duration-100 group-hover/folder:pointer-events-auto group-hover/folder:opacity-100 [.rail-folder:has(:focus-visible)_&]:pointer-events-auto [.rail-folder:has(:focus-visible)_&]:opacity-100 has-[[data-state=open]]:pointer-events-auto has-[[data-state=open]]:opacity-100"

/**
 * One of the person's folders of Apexes, in a project folder's row language: a 28 px header, its name in medium, its
 * glyph turning into the chevron under the pointer, its actions there too. Folded, it says only that something in it
 * needs the person. Deleting it puts its Apexes back at the top level.
 */
function ApexFolderSection({ folder, threads, first, last, children }: { folder: ApexFolder; threads: string; first: boolean; last: boolean; children: ReactNode }) {
  const closed = Boolean(folder.folded)
  const rows = useFoldAway(closed)
  const editing = useApexFolderEdit((state) => state.editing === folder.id)
  const [name, setName] = useState(folder.name)
  const dropping = useApexDrag((state) => state.drag?.into === folder.id)
  const asking = useRailAcp((state) => closed && threads.split("\n").some((thread) => threadAsking(state, thread).length > 0))
  const toggle = () => {
    rows.fold()
    foldApexFolderById(folder.id, !closed)
  }
  const rename = () => {
    setName(folder.name)
    apexFolderEditStore.set({ editing: folder.id })
  }
  const done = (keep: boolean) => {
    if (keep) renameApexFolderTo(folder.id, name)
    apexFolderEditStore.set({ editing: null })
  }
  // Its Threads that aren't Apexes, by value: what Promote folder to Apex moves in as the new Apex's Fins.
  const plain = useApexes((state) => threads.split("\n").filter((thread) => thread && !state.byThread[thread]).join("\n"))
  const promotable = usePromoteOffered()
  const contentId = `apex-folder-${folder.id}`
  const items = (
    <>
      <MenuItem data-apex-folder-action="rename" onSelect={rename}>
        <PencilLineIcon className="size-3.5" />Rename
      </MenuItem>
      <MenuItem data-apex-folder-action="fold" onSelect={toggle}>
        {closed ? <ChevronsUpDownIcon className="size-3.5" /> : <ChevronsDownUpIcon className="size-3.5" />}{closed ? "Expand" : "Collapse"}
      </MenuItem>
      {first ? null : (
        <MenuItem data-apex-folder-action="move-up" onSelect={() => moveApexFolderBy(folder.id, -1)}>
          <ArrowUpIcon className="size-3.5" />Move up
        </MenuItem>
      )}
      {last ? null : (
        <MenuItem data-apex-folder-action="move-down" onSelect={() => moveApexFolderBy(folder.id, 1)}>
          <ArrowDownIcon className="size-3.5" />Move down
        </MenuItem>
      )}
      {plain && promotable ? (
        <MenuItem data-apex-folder-action="promote" onSelect={() => openPromoteFolder({ id: folder.id, name: folder.name, threads: plain.split("\n") })}>
          <ApexMark className="size-3.5" />Promote folder to Apex…
        </MenuItem>
      ) : null}
      <MenuSeparator />
      <MenuItem data-apex-folder-action="delete" onSelect={() => deleteApexFolderById(folder.id)}>
        <Trash2Icon className="size-3.5" />Delete folder
      </MenuItem>
    </>
  )
  const header = (
    <div data-apex-folder={folder.id} data-flip-key={`apex-folder:${folder.id}`} className={cn("rail-folder rail-calm group/folder relative flex h-7 w-full items-center transition-colors duration-100 hover:bg-fill-hover data-[state=open]:bg-fill-hover", dropping && "bg-fill-selected hover:bg-fill-selected")}>
      {editing ? (
        <span className="flex min-w-0 flex-1 items-center gap-2 self-stretch px-2">
          <FolderIcon aria-hidden className="size-[15px] shrink-0 stroke-[1.75] text-faint" />
          <input
            autoFocus
            aria-label="Folder name"
            value={name}
            maxLength={80}
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              event.stopPropagation()
              if (event.key === "Enter") done(true)
              if (event.key === "Escape") done(false)
            }}
            onBlur={() => done(true)}
            className="h-6 min-w-0 flex-1 bg-raised px-1 text-ui font-medium text-foreground ring-1 ring-hairline focus:outline-none"
          />
        </span>
      ) : (
        <button
          type="button"
          data-folder-toggle={`apex:${folder.id}`}
          aria-expanded={!closed}
          aria-controls={contentId}
          onClick={toggle}
          onDoubleClick={rename}
          className="flex min-w-0 flex-1 items-center gap-2 self-stretch px-2 text-left"
        >
          <span className="relative flex size-[18px] shrink-0 items-center justify-center text-faint">
            <FolderIcon aria-hidden className={cn("size-[15px] stroke-[1.75]", MARK_HIDES)} />
            <ChevronRightIcon aria-hidden className={cn("absolute size-3.5 opacity-0 transition-[opacity,transform] duration-200 ease-out group-hover/folder:opacity-100 [.rail-folder:has(:focus-visible)_&]:opacity-100", !closed && "rotate-90")} />
          </span>
          <span data-apex-folder-name className="rail-fade min-w-8 flex-1 text-ui font-medium text-foreground/80">{folder.name}</span>
          <span data-row-end className="flex shrink-0 items-center pr-1.5">
            {asking ? <span data-folder-needs aria-label="Something here needs you" className="rail-attention-dot" /> : null}
          </span>
        </button>
      )}
      {editing ? null : (
        <span data-tip-quiet className={cn("rail-row-actions", ACTIONS)}>
          <Menu modal={false}>
            <MenuTrigger asChild>
              <button type="button" aria-label={`Actions for ${folder.name}`} className="pressable flex size-6 shrink-0 items-center justify-center text-faint transition-colors duration-100 hover:bg-fill-hover hover:text-foreground data-[state=open]:bg-fill-hover data-[state=open]:text-foreground">
                <MoreHorizontalIcon className="size-3.5" />
              </button>
            </MenuTrigger>
            <MenuContent align="end" sideOffset={4} className="min-w-44" onCloseAutoFocus={(event) => { if (apexFolderEditStore.get().editing) event.preventDefault() }}>{items}</MenuContent>
          </Menu>
        </span>
      )}
    </div>
  )
  return (
    <section data-apex-folder-section={folder.id} data-apex-folder-name={folder.name} className="pb-1">
      <ContextMenu modal={false}>
        <ContextMenuTrigger asChild>{header}</ContextMenuTrigger>
        <ContextMenuContent className="min-w-44" onCloseAutoFocus={(event) => { if (apexFolderEditStore.get().editing) event.preventDefault() }}>{items}</ContextMenuContent>
      </ContextMenu>
      <div id={contentId} className={cn("grid transition-[grid-template-rows] duration-200 ease-out", closed ? "grid-rows-[0fr]" : "grid-rows-[1fr]")}>
        <div className="rail-nest min-h-0 overflow-hidden" inert={closed} data-folding={rows.folding || undefined}>
          {rows.drawn ? children : null}
        </div>
      </div>
    </section>
  )
}

/**
 * The lifted Apex just under the pointer (clear of the line, which stands where the pointer is), the line where it
 * would land, and what a drop did, said to a screen reader.
 */
function ApexDragLayer() {
  const drag = useApexDrag((state) => state.drag)
  const said = useApexDrag((state) => state.said)
  const announcer = <span aria-live="polite" className="sr-only">{said}</span>
  if (!drag) return announcer
  const rail = document.querySelector(".thread-jump-scope [data-rail-scroller]")?.getBoundingClientRect()
  return (
    <>
      {announcer}
      {rail
        ? createPortal(
            <>
              {drag.line ? <span aria-hidden data-apex-drop-line className="pointer-events-none fixed z-50 h-0.5 bg-foreground/45" style={drag.line} /> : null}
              <span aria-hidden data-apex-drag-ghost className="card-floating pointer-events-none fixed z-50 flex h-8 items-center gap-2 px-2 text-ui text-foreground" style={{ top: drag.y + 8, left: rail.left + 20, width: rail.width - 28 }}>
                <ApexAvatar project={drag.project} size={20} />
                <span className="truncate">{drag.title}</span>
              </span>
            </>,
            document.body
          )
        : null}
    </>
  )
}
