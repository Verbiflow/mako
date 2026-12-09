import { useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react"
import { appearanceBackground, appearanceName, BACKGROUNDS, BUILT_IN_THEMES, builtInTheme, MAKO_THEME, SAVED_THEMES_MAX, type Appearance, type BackgroundId, type Theme } from "@mako/host/contracts/appearance"
import { Action } from "@/components/ui/kit"
import { chosenAppearance, chosenBackground, endPreview, previewAppearance, THEME_PAINTED } from "@/state/appearance"
import { cn } from "@/lib/utils"

/**
 * The look's pickers: palettes and backgrounds, each a row of tiles. Pointing at a tile or moving to it with the arrows
 * shows it on the whole window until the pointer or focus leaves; a click, Enter or Space chooses it. Delete forgets a
 * saved palette. An agent's change says which Thread made it, with Undo, and a palette an agent made but didn't keep can
 * be kept here by its name.
 *
 * Self-contained: they read nothing and write nothing themselves, so the desk and the web hand them their own
 * preference, and they sit in whichever Settings section the person looks for them.
 */
export interface LookProps {
  appearance: Appearance | null
  saved: readonly Theme[]
  onChoose: (next: Appearance) => void
  onSave: (next: Theme[]) => void
  onUndo: () => void
}

export function ThemePicker({ appearance, saved, onChoose, onSave, onUndo }: LookProps) {
  const light = useLight()
  const current = appearanceName(appearance ?? undefined)
  const unsaved = appearance?.custom && !saved.some((theme) => theme.name === appearance.custom?.name) ? appearance.custom : undefined
  const themes = [...BUILT_IN_THEMES, ...saved, ...(unsaved ? [unsaved] : [])]

  const choose = (theme: Theme) => {
    endPreview()
    onChoose(chosenAppearance(appearance, theme, builtInTheme(theme.name) !== undefined))
  }
  const forget = (theme: Theme) => {
    if (!saved.includes(theme)) return
    endPreview()
    onSave(saved.filter((each) => each !== theme))
    if (theme.name === current) onChoose(chosenAppearance(appearance, builtInTheme(MAKO_THEME)!, true))
  }

  return (
    <div className="flex flex-col gap-2" data-theme-picker>
      <Tiles label="Palette">
        {themes.map((theme) => (
          <Tile
            key={theme.name}
            name={theme.name}
            title={theme === unsaved ? `${theme.name} (not kept)` : theme.name}
            selected={theme.name === current}
            first={theme.name === MAKO_THEME}
            onPreview={() => previewAppearance({ theme })}
            onChoose={() => choose(theme)}
            onForget={() => forget(theme)}
          >
            <Swatch mode={light ? theme.light : theme.dark} />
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
    </div>
  )
}

/** What lies behind an empty Thread: today's engraving, its recolourings, and backgrounds of their own. */
export function BackgroundPicker({ appearance, onChoose }: Pick<LookProps, "appearance" | "onChoose">) {
  const current = appearanceBackground(appearance)
  const choose = (background: BackgroundId) => {
    endPreview()
    onChoose(chosenBackground(appearance, background))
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

function Tile({ name, title, selected, first, onPreview, onChoose, onForget, children }: {
  name: string
  title: string
  selected: boolean
  /** Takes the row's focus when nothing in it is chosen. */
  first: boolean
  onPreview: () => void
  onChoose: () => void
  onForget?: () => void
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
      className="group flex w-16 cursor-pointer flex-col items-center gap-1 outline-none"
    >
      <span
        className={cn(
          "flex size-12 overflow-hidden outline-offset-2 group-focus-visible:outline-2 group-focus-visible:outline-ring",
          selected ? "outline-2 outline-foreground" : "outline-1 outline-hairline group-hover:outline-ring"
        )}
      >
        {children}
      </span>
      <span className={cn("max-w-full truncate text-label", selected ? "text-foreground" : "text-muted-foreground")}>{name}</span>
    </div>
  )
}

/** The palette in the mode the window wears: its chrome, a pane on it with a line of text, and the accent's mark. */
function Swatch({ mode }: { mode: Theme["dark"] }) {
  return (
    <span aria-hidden className="flex size-full items-end p-1.5" style={{ background: mode.background }}>
      <span className="flex h-6 w-full items-center gap-1 px-1" style={{ background: mode.surface }}>
        <span className="h-0.5 flex-1" style={{ background: mode.text }} />
        <span className="size-1.5 rounded-full" style={{ background: mode.accent }} />
      </span>
    </span>
  )
}
