import { useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react"
import { ChevronRightIcon } from "lucide-react"
import { appearanceBackground, appearanceName, appearanceSidebar, appearanceTheme, BACKGROUNDS, builtInTheme, LOOKS, MAKO_THEME, SAVED_THEMES_MAX, type Appearance, type BackgroundId, type SidebarLook, type Theme } from "@mako/host/contracts/appearance"
import { Action, Segmented } from "@/components/ui/kit"
import { chosenLook, chosenPart, endPreview, glassAllowed, previewAppearance, THEME_PAINTED } from "@/state/appearance"
import { cn } from "@/lib/utils"

/**
 * Settings › Appearance's look: a row of cards, each a palette with the background and sidebar that suit it, set in one
 * click; pointing at one or moving to it with the arrows shows it on the whole window until the pointer or focus
 * leaves. Customize, folded, changes the background or the sidebar on their own. Mako's own card is today's look, and
 * the default. No sliders and no tokens: an agent makes a palette of its own (`appearance_set`), which shows here as a
 * card, with Keep to save it by name and Delete to forget a saved one.
 *
 * Self-contained: it reads nothing and writes nothing itself, so the desk and the web hand it their own preference, and
 * it sits wherever Settings puts it.
 */
export interface LookProps {
  appearance: Appearance | null
  saved: readonly Theme[]
  onChoose: (next: Appearance) => void
  onSave: (next: Theme[]) => void
  onUndo: () => void
  /** Offer the sidebar's look: a phone has no rail, so its Customize is the background alone. */
  sidebarShown?: boolean
}

interface Card {
  name: string
  theme: Theme
  builtIn: boolean
  background: BackgroundId
  sidebar: SidebarLook
  unsaved?: true
}

export function LookPicker({ appearance, saved, onChoose, onSave, onUndo, sidebarShown = true }: LookProps) {
  const light = useLight()
  const [open, setOpen] = useState(false)
  const current = appearanceName(appearance ?? undefined)
  const background = appearanceBackground(appearance)
  const sidebar = appearanceSidebar(appearance)
  const unsaved = appearance?.custom && !saved.some((theme) => theme.name === appearance.custom?.name) ? appearance.custom : undefined
  // SAFETY: every look names a built-in palette (`LOOKS`, held by scripts/test-appearance.ts).
  const presets: Card[] = LOOKS.map((look) => ({ name: look.name, theme: builtInTheme(look.theme)!, builtIn: true, background: look.background, sidebar: look.sidebar }))
  // A palette of the person's own, or an agent's, wears the background and sidebar in effect.
  const own: Card[] = [...saved, ...(unsaved ? [unsaved] : [])].map((theme) => ({ name: theme.name, theme, builtIn: false, background, sidebar, ...(theme === unsaved && { unsaved: true as const }) }))
  const cards = [...presets, ...own]
  const choose = (card: Card) => {
    endPreview()
    onChoose(chosenLook(card.theme, card.builtIn, card.background, card.sidebar))
  }
  const forget = (card: Card) => {
    if (card.builtIn || card.unsaved) return
    endPreview()
    onSave(saved.filter((theme) => theme.name !== card.name))
    // SAFETY: Mako's own look is the first of `LOOKS`.
    if (card.name === current) choose(presets[0]!)
  }

  return (
    <div className="flex flex-col gap-3" data-look-picker>
      <Tiles label="Look">
        {cards.map((card) => (
          <Tile
            key={card.name}
            name={card.name}
            title={card.unsaved ? `${card.name} (not kept)` : card.name}
            selected={card.name === current}
            first={card.name === MAKO_THEME}
            onPreview={() => previewAppearance({ theme: card.theme, background: card.background, sidebar: card.sidebar })}
            onChoose={() => choose(card)}
            onForget={card.builtIn || card.unsaved ? undefined : () => forget(card)}
            wide
          >
            <Miniature mode={light ? card.theme.light : card.theme.dark} background={card.background} sidebar={card.sidebar} />
          </Tile>
        ))}
      </Tiles>
      {appearance?.by ? (
        <div className="flex items-center gap-2 text-label text-muted-foreground">
          <span className="min-w-0 truncate">Set by {appearance.by.title || "a Thread"}</span>
          <Action size="xs" tone="tonal" onClick={onUndo}>Undo</Action>
        </div>
      ) : unsaved ? (
        <div className="flex items-center gap-2 text-label text-muted-foreground">
          <Action size="xs" tone="tonal" onClick={() => onSave([unsaved, ...saved].slice(0, SAVED_THEMES_MAX))}>Keep {unsaved.name}</Action>
        </div>
      ) : null}
      <div>
        <button
          type="button"
          aria-expanded={open}
          data-look-customize
          onClick={() => setOpen(!open)}
          className="pressable -ml-1 flex h-7 items-center gap-1 px-1 text-label text-muted-foreground hover:text-foreground"
        >
          <ChevronRightIcon className={cn("size-3 transition-transform duration-100", open && "rotate-90")} />
          Customize
        </button>
        {open ? (
          <div className="mt-2 flex flex-col gap-3 pl-4">
            <div className="flex flex-col gap-2">
              <div className="text-label text-muted-foreground">Background, behind an empty Thread</div>
              <BackgroundPicker appearance={appearance} onChoose={onChoose} />
            </div>
            {sidebarShown ? (
              <div className="flex items-center justify-between gap-4">
                <div className="text-label text-muted-foreground">Sidebar</div>
                <Segmented<SidebarLook>
                  label="Sidebar"
                  value={sidebar}
                  options={[
                    { value: "solid", label: "Solid" },
                    { value: "tinted", label: "Tinted" },
                    // Glass where it holds here: not under Reduce transparency, nor for a palette whose text wouldn't read on it.
                    ...(glassAllowed(appearanceTheme(appearance ?? undefined)) ? [{ value: "glass" as const, label: "Glass" }] : []),
                  ]}
                  onChange={(next) => onChoose(chosenPart(appearance, { sidebar: next }))}
                />
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}

/** What lies behind an empty Thread: today's engraving, its recolourings, and backgrounds of their own. */
export function BackgroundPicker({ appearance, onChoose }: Pick<LookProps, "appearance" | "onChoose">) {
  const current = appearanceBackground(appearance)
  const choose = (background: BackgroundId) => {
    endPreview()
    onChoose(chosenPart(appearance, { background }))
  }
  return (
    <Tiles label="Background">
      {BACKGROUNDS.map((background) => (
        <Tile
          key={background.id}
          name={background.name}
          title={background.moves ? `${background.name}, moving` : background.name}
          selected={background.id === current}
          first={background.id === BACKGROUNDS[0].id}
          onPreview={() => previewAppearance({ background: background.id })}
          onChoose={() => choose(background.id)}
        >
          <span aria-hidden className="background-tile" data-background={background.id} />
        </Tile>
      ))}
    </Tiles>
  )
}

/** Whether the page wears the light mode now, heard on each change of look. */
function useLight(): boolean {
  return useSyncExternalStore(
    (changed) => {
      document.addEventListener(THEME_PAINTED, changed)
      return () => document.removeEventListener(THEME_PAINTED, changed)
    },
    () => document.documentElement.classList.contains("light"),
    // Drawn without a page (a test's render to markup): the dark mode, Mako's own default.
    () => false
  )
}

/** A row of tiles as one listbox: the arrows, Home and End move along it, Escape ends the preview. */
function Tiles({ label, children }: { label: string; children: ReactNode }) {
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    const options = [...event.currentTarget.querySelectorAll<HTMLElement>("[role=option]")]
    const at = options.findIndex((option) => option === document.activeElement)
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : undefined
    const to = step !== undefined ? (at + step + options.length) % options.length : event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 : undefined
    if (to !== undefined) {
      event.preventDefault()
      options[to]?.focus()
    } else if (event.key === "Escape" && at >= 0) {
      event.preventDefault()
      endPreview()
      options[at]?.blur()
    }
  }
  return (
    <div
      role="listbox"
      aria-label={label}
      aria-orientation="horizontal"
      className="flex flex-wrap gap-2"
      onKeyDown={keys}
      onPointerLeave={endPreview}
      onBlur={(event) => {
        if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) endPreview()
      }}
    >
      {children}
    </div>
  )
}

function Tile({ name, title, selected, first, onPreview, onChoose, onForget, wide = false, children }: {
  name: string
  title: string
  selected: boolean
  /** Takes the row's focus when nothing in it is chosen. */
  first: boolean
  onPreview: () => void
  onChoose: () => void
  onForget?: () => void
  /** A look's card, wider than a background's tile. */
  wide?: boolean
  children: ReactNode
}) {
  return (
    <div
      role="option"
      aria-selected={selected}
      // One tab stop per row: the chosen tile, and the first while the choice isn't in the row.
      tabIndex={selected || first ? 0 : -1}
      data-look-option={name}
      title={title}
      onPointerEnter={onPreview}
      onFocus={onPreview}
      onClick={onChoose}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault()
          onChoose()
        } else if (onForget && (event.key === "Delete" || event.key === "Backspace")) {
          event.preventDefault()
          onForget()
        }
      }}
      className={cn("group flex cursor-pointer flex-col items-center gap-1 outline-none", wide ? "w-24" : "w-16")}
    >
      <span
        className={cn(
          "flex overflow-hidden outline-offset-2 group-focus-visible:outline-2 group-focus-visible:outline-ring",
          wide ? "h-14 w-24" : "size-12",
          selected ? "outline-2 outline-foreground" : "outline-1 outline-hairline group-hover:outline-ring"
        )}
      >
        {children}
      </span>
      <span className={cn("max-w-full truncate text-label", selected ? "text-foreground" : "text-muted-foreground")}>{name}</span>
    </div>
  )
}

/**
 * A look in small, in the mode the window wears: its chrome down the left as the sidebar sits (solid, or washed with
 * the accent), and a pane with its background, a line of text and the accent's mark.
 */
function Miniature({ mode, background, sidebar }: { mode: Theme["dark"]; background: BackgroundId; sidebar: SidebarLook }) {
  const chrome = sidebar === "tinted" ? `color-mix(in oklab, ${mode.background} 88%, ${mode.accent})` : sidebar === "glass" ? `color-mix(in oklab, ${mode.background} 55%, transparent)` : mode.background
  return (
    <span aria-hidden className="flex size-full" style={{ background: mode.background }} data-look-miniature={sidebar}>
      <span className="flex w-5 shrink-0 flex-col gap-1 p-1" style={{ background: chrome }}>
        {[0, 1, 2].map((row) => <span key={row} className="h-0.5 w-full opacity-50" style={{ background: mode.text }} />)}
      </span>
      <span className="relative m-1 ml-0 flex flex-1 flex-col justify-between overflow-hidden p-1" style={{ background: mode.surface }}>
        <span className="relative z-10 flex items-center gap-1">
          <span className="h-0.5 flex-1" style={{ background: mode.text }} />
          <span className="size-1.5 rounded-full" style={{ background: mode.accent }} />
        </span>
        <span className="background-tile absolute inset-x-0 bottom-0 h-1/2" data-background={background} />
      </span>
    </span>
  )
}
