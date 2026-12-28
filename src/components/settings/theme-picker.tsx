import { useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent, type ReactNode } from "react"
import { CheckIcon, ChevronRightIcon } from "lucide-react"
import { appearanceBackground, appearanceName, appearanceTheme, BACKGROUNDS, builtInTheme, LOOKS, MAKO_THEME, SAVED_THEMES_MAX, type Appearance, type BackgroundId, type SidebarLook, type Theme } from "@mako/host/contracts/appearance"
import { Action, Segmented } from "@/components/ui/kit"
import { chosenLook, chosenPart, endPreview, glassAllowed, previewAppearance, sidebarInEffect, THEME_PAINTED } from "@/state/appearance"
import { cn } from "@/lib/utils"

/**
 * Settings › Appearance's theme: a row of cards, each a palette with the background that suits it and glass chrome,
 * set in one click; pointing at one or moving to it with the arrows shows it on the whole window until the pointer or
 * focus leaves. Below them, one folded "Customize", which changes the chosen theme's background or its chrome (glass or
 * solid), and puts back the theme's own. Mako's card comes first and is the default. No sliders and no tokens: an agent
 * makes a palette of its own (`appearance_set`), which shows here as a card, with Keep to save it by name and Delete
 * to forget a saved one.
 *
 * Self-contained: it reads nothing and writes nothing itself, so the desk and the web hand it their own preference, and
 * it sits wherever Settings puts it.
 */
interface ThemeProps {
  appearance: Appearance | null
  saved: readonly Theme[]
  onChoose: (next: Appearance) => void
  onSave: (next: Theme[]) => void
  onUndo: () => void
  /** Offer the chrome's look: a phone has no sidebars, so its Customize is the background alone. */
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

export function ThemePicker({ appearance, saved, onChoose, onSave, onUndo, sidebarShown = true }: ThemeProps) {
  const light = useLight()
  const [open, setOpen] = useState(false)
  const current = appearanceName(appearance ?? undefined)
  const background = appearanceBackground(appearance)
  const sidebar = sidebarInEffect(appearance)
  const unsaved = appearance?.custom && !saved.some((theme) => theme.name === appearance.custom?.name) ? appearance.custom : undefined
  // SAFETY: every look names a built-in palette (`LOOKS`, held by scripts/test-appearance.ts).
  const presets: Card[] = LOOKS.map((look) => ({ name: look.name, theme: builtInTheme(look.theme)!, builtIn: true, background: look.background, sidebar: look.sidebar }))
  // A palette of the person's own, or an agent's, wears the background and chrome in effect.
  const own: Card[] = [...saved, ...(unsaved ? [unsaved] : [])].map((theme) => ({ name: theme.name, theme, builtIn: false, background, sidebar, ...(theme === unsaved && { unsaved: true as const }) }))
  const cards = [...presets, ...own]
  // The chosen card wears what's in effect, customized or not; what Reset puts back is its own.
  const chosenCard = cards.find((card) => card.name === current && card.builtIn === !appearance?.custom)
  const customized = chosenCard?.builtIn === true && (chosenCard.background !== background || chosenCard.sidebar !== sidebar)
  const choose = (card: Card) => {
    endPreview()
    onChoose(chosenLook(card.theme, card.builtIn, card.background, card.sidebar))
  }
  const forget = (card: Card) => {
    if (card.builtIn || card.unsaved) return
    endPreview()
    onSave(saved.filter((theme) => theme.name !== card.name))
    // SAFETY: Mako's own look is the first of `LOOKS`.
    if (card === chosenCard) choose(presets[0]!)
  }
  const glassHere = glassAllowed(appearanceTheme(appearance ?? undefined))

  return (
    <div className="flex flex-col gap-3" data-theme-picker>
      <Tiles label="Theme">
        {cards.map((card) => {
          const selected = card === chosenCard
          const label = !card.builtIn && builtInTheme(card.name) ? `${card.name} (custom)` : card.name
          return (
            <Tile
              key={`${card.builtIn}:${card.name}`}
              name={label}
              title={card.unsaved ? `${label} (not kept)` : label}
              selected={selected}
              first={!chosenCard && card.name === MAKO_THEME}
              onPreview={() => previewAppearance({ theme: card.theme, background: card.background, sidebar: card.sidebar })}
              onChoose={() => choose(card)}
              onForget={card.builtIn || card.unsaved ? undefined : () => forget(card)}
              wide
            >
              <Miniature mode={light ? card.theme.light : card.theme.dark} background={selected ? background : card.background} sidebar={selected ? sidebar : card.sidebar} />
            </Tile>
          )
        })}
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
          data-theme-customize
          onClick={() => setOpen(!open)}
          className="pressable -ml-1 flex h-7 items-center gap-1 px-1 text-label text-muted-foreground hover:text-foreground"
        >
          <ChevronRightIcon className={cn("size-3 transition-transform duration-100", open && "rotate-90")} />
          Customize {current}
          {customized ? <span className="text-faint">· customized</span> : null}
        </button>
        {open ? (
          <div className="mt-2 flex flex-col gap-4 pl-4">
            <div className="flex flex-col gap-2">
              <div>
                <div className="text-label text-foreground">Background</div>
                <p className="text-label text-muted-foreground">{sidebarShown ? "Fills new Threads and shows through Glass" : "Behind an empty Thread"}</p>
              </div>
              <BackgroundPicker appearance={appearance} onChoose={onChoose} />
            </div>
            {sidebarShown ? (
              <div className="flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-label text-foreground">Sidebars and title bar</div>
                  <p className="text-label text-muted-foreground">
                    {glassHere ? "Glass also shows a dimmer background behind messages" : `Solid keeps ${current}’s text readable`}
                  </p>
                </div>
                <Segmented<SidebarLook>
                  label="Sidebars and title bar"
                  value={glassHere ? sidebar : "solid"}
                  disabled={!glassHere}
                  options={[
                    { value: "glass", label: "Glass" },
                    { value: "solid", label: "Solid" },
                  ]}
                  onChange={(next) => onChoose(chosenPart(appearance, { sidebar: next }))}
                />
              </div>
            ) : null}
            {customized && chosenCard ? (
              <div>
                <Action size="xs" tone="tonal" onClick={() => choose(chosenCard)}>Reset to {chosenCard.name}’s own</Action>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}

/** What lies behind an empty Thread and the glass chrome: today's engraving, its recolourings, and backgrounds of their own. */
function BackgroundPicker({ appearance, onChoose }: Pick<ThemeProps, "appearance" | "onChoose">) {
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
      className={label === "Theme" ? "theme-grid grid gap-3" : "flex flex-wrap gap-2"}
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

function Tile({ name, title, selected, first = false, onPreview, onChoose, onForget, wide = false, children }: {
  name: string
  title: string
  selected: boolean
  /** Takes the row's focus when nothing in it is chosen. */
  first?: boolean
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
      data-theme-option={name}
      title={title}
      onPointerEnter={(event) => { if (event.pointerType !== "touch") onPreview() }}
      onFocus={(event) => { if (event.currentTarget.matches(":focus-visible")) onPreview() }}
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
      className={cn("group flex cursor-pointer flex-col items-center gap-1 outline-none", wide ? "min-w-0" : "w-16")}
    >
      <span
        className={cn(
          "flex overflow-hidden outline-offset-2 group-focus-visible:outline-2 group-focus-visible:outline-sea",
          wide ? "h-14 w-full" : "size-12",
          selected ? "outline-2 outline-foreground" : "outline-1 outline-hairline group-hover:outline-ring"
        )}
      >
        {children}
      </span>
      <span className={cn("flex max-w-full items-center gap-1 text-label", selected ? "font-medium text-foreground" : "text-muted-foreground")}>
        {selected ? <CheckIcon aria-hidden className="size-3 shrink-0" /> : null}
        <span className="truncate">{name}</span>
      </span>
    </div>
  )
}

/**
 * A theme in small, in the mode the window wears: its chrome down the left, glass with the palette's light through it
 * or solid, and a pane with its background, a line of text and the accent's mark.
 */
function Miniature({ mode, background, sidebar }: { mode: Theme["dark"]; background: BackgroundId; sidebar: SidebarLook }) {
  // Keep the artwork independent of the palette being previewed on the rest of the page.
  const colours: CSSProperties & Record<`--${string}`, string> = {
    "--shell": mode.background,
    "--surface": mode.surface,
    "--foreground": mode.text,
    "--sea": mode.accent,
    "--fin-glint": mode.accent,
  }
  return (
    <span aria-hidden className="theme-miniature relative flex size-full" style={colours} data-theme-miniature={sidebar}>
      <span className="flex w-1/4 flex-col gap-1 px-1 pt-2">
        <span className="h-1 bg-sea" />
        <span className="h-0.5 bg-foreground opacity-60" />
        <span className="h-0.5 w-2/3 bg-foreground opacity-40" />
      </span>
      <span className="relative my-1 mr-1 flex flex-1 flex-col overflow-hidden bg-surface">
        <span className="flex items-center gap-1 p-1.5">
          <span className="h-0.5 w-1/2 bg-foreground" />
          <span className="ml-auto size-2 rounded-full bg-sea" />
        </span>
        <span className="background-tile flex-1" data-background={background} />
      </span>
    </span>
  )
}
