import { useEffect, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent, type ReactNode } from "react"
import { CheckIcon } from "lucide-react"
import { appearanceName, appearanceTheme, artStyle, ART_STYLES, THEME_COLLECTIONS, MAKO_THEME, SAVED_THEMES_MAX, type Appearance, type SidebarLook, type Theme } from "@mako/host/contracts/appearance"
import { placeNamed } from "@mako/host/contracts/places"
import { Action, Segmented, SettingRow, Toggle } from "@/components/ui/kit"
import { useLight } from "@/components/ui/use-light"
import { Scene } from "@/components/ui/scene"
import { chosenLook, chosenPart, endPreview, glassAllowed, previewAppearance, REDUCED_GLASS, sidebarInEffect, useBackground } from "@/state/appearance"
import { cn } from "@/lib/utils"

const cardsByGroup = Object.entries(THEME_COLLECTIONS)
const styleNames = { cinematic: "Cinematic", painted: "Hand-painted", woodblock: "Woodblock" }

function useMedia(query: string) {
  return useSyncExternalStore((update) => {
    const media = matchMedia(query)
    media.addEventListener("change", update)
    return () => media.removeEventListener("change", update)
  }, () => matchMedia(query).matches, () => false)
}

export function ThemePicker({ appearance, saved, onChoose, onSave, onUndo, sidebarShown = true }: ThemeProps) {
  const light = useLight()
  useEffect(() => endPreview, [])
  const reduced = useMedia("(prefers-reduced-motion: reduce)")
  const opaque = useMedia(REDUCED_GLASS)
  const current = appearanceName(appearance)
  const custom = appearance?.custom
  const unsaved = custom && !saved.some((theme) => theme.name === custom.name) ? custom : undefined
  const own = unsaved ? [unsaved, ...saved] : saved
  const selectedGroup = custom ? "Custom" : cardsByGroup.find(([, themes]) => themes.some(({ name }) => name === current))?.[0] ?? "Core"
  const [browsing, browse] = useState<{ from: string; group: string }>()
  const collections = new Map<string, readonly Theme[]>(cardsByGroup)
  if (own.length) collections.set("Custom", own)
  const group = browsing?.from === selectedGroup && collections.has(browsing.group) ? browsing.group : selectedGroup
  const cards = collections.get(group) ?? []
  const builtIn = group !== "Custom"
  const style = artStyle(appearance)
  const shown = useBackground((state) => state)
  const place = placeNamed(shown.scene)
  const heading = custom ? current : shown.scene
  const motion = shown.motion && !reduced
  const canGlass = !opaque && (!globalThis.CSS || CSS.supports("backdrop-filter", "blur(1px)")) && glassAllowed(appearanceTheme(appearance ?? undefined))
  const sidebar = canGlass ? sidebarInEffect(appearance) : "solid"
  const change = (next: Appearance) => {
    // Commit under the preview so releasing it never repaints the previous palette.
    onChoose(next)
    endPreview()
    browse(undefined)
  }
  const choose = (theme: Theme) => change(chosenLook(theme, builtIn, appearance))
  const forget = (theme: Theme) => {
    onSave(saved.filter((each) => each.name !== theme.name))
    if (theme.name === custom?.name) change(chosenPart(appearance, { style: undefined, theme: MAKO_THEME, custom: undefined }))
  }
  return (
    <div className="flex flex-col gap-3" data-theme-picker>
      <div className="flex items-baseline gap-2">
        <strong className="text-ui font-medium">{!custom && heading === MAKO_THEME ? "Classic" : heading}</strong>
        {place && <span className="text-label text-muted-foreground">{place.shore}</span>}
      </div>
      <div aria-hidden className="theme-preview relative isolate overflow-hidden bg-shell" data-material={sidebar}>
        <Scene name={shown.scene} style={shown.style} motion={motion} />
        {sidebarShown && <><span className="preview-rail" /><span className="preview-composer"><span>↑</span></span></>}
      </div>
      <div className="flex flex-wrap gap-1" role="group" aria-label="Collection">
        {[...collections.keys()].map((key) => (
          <button type="button" key={key} aria-pressed={group === key} onClick={() => browse({ group: key, from: selectedGroup })}
            className="pressable px-2 py-1 text-label font-medium text-muted-foreground hover:bg-fill-hover aria-pressed:bg-raised aria-pressed:text-foreground">{key}</button>
        ))}
      </div>
      <Tiles>
        {cards.map((card, index) => {
          const selected = group === selectedGroup && card.name === current
          const next = chosenLook(card, builtIn, appearance)
          const theme = appearanceTheme(next)
          const palette = theme ?? card
          const mode = light ? palette.light : palette.dark
          const colours: CSSProperties & Record<`--${string}`, string> = { "--shell": mode.background, "--surface": mode.surface, "--sea": mode.accent, "--foreground": mode.text, background: mode.background }
          const scene = builtIn ? card.name : MAKO_THEME
          return (
            <Tile key={group + card.name} name={card.name} title={card.name === MAKO_THEME && builtIn ? "Classic" : card.name}
              selected={selected} first={group !== selectedGroup && index === 0}
              onPreview={() => previewAppearance({ theme, scene, style })}
              onChoose={() => choose(card)}
              onForget={builtIn || card === unsaved ? undefined : () => forget(card)}>
              {builtIn ? <span className="relative flex size-full overflow-hidden" style={colours}>
                <Scene name={card.name} style={style} small />
              </span> : <Miniature mode={mode} sidebar={sidebar} />}
            </Tile>
          )
        })}
      </Tiles>
      {appearance?.by && <div className="flex items-center gap-2 text-label text-muted-foreground">
        <span className="min-w-0 truncate">Set by {appearance.by.title || "a Thread"}</span>
        <Action size="xs" tone="tonal" onClick={onUndo}>Undo</Action>
      </div>}
      {unsaved && <div><Action size="xs" tone="tonal" onClick={() => onSave([unsaved, ...saved].slice(0, SAVED_THEMES_MAX))}>Keep {unsaved.name}</Action></div>}
      {custom && !unsaved && <div><Action size="xs" tone="tonal" onClick={() => forget(custom)}>Delete {custom.name}</Action></div>}
      <div data-setting-row="art-style">
        <div data-setting-title className="mb-2 text-ui font-medium">Art style</div>
        <div role="group" aria-label="Art style" className="grid grid-cols-3 gap-2">
          {ART_STYLES.map((value) => (
            <button key={value} type="button" aria-pressed={style === value}
              onClick={() => change(chosenPart(appearance, { style: value }))}
              className="pressable flex min-w-0 flex-col items-center gap-1 text-label text-muted-foreground aria-pressed:font-medium aria-pressed:text-foreground">
              <span className="pointer-events-none relative flex h-14 w-full overflow-hidden bg-shell"><Scene name={custom ? MAKO_THEME : current} style={value} small /></span>
              <span>{style === value && <CheckIcon className="mr-1 inline size-3" />}{styleNames[value]}</span>
            </button>
          ))}
        </div>
      </div>
      <div>
        {sidebarShown && <SettingRow title="Material" description={canGlass ? undefined : opaque ? "Your display settings use solid surfaces." : "Solid keeps this theme readable."}>
          <Segmented<SidebarLook> label="Material" value={sidebar} disabled={!canGlass}
            options={[{ value: "solid", label: "Solid" }, { value: "glass", label: "Glass" }]}
            onChange={(value) => change(chosenPart(appearance, { sidebar: value }))} />
        </SettingRow>}
        <SettingRow title="Background motion" description={reduced ? "Paused by Reduce Motion." : undefined}>
          <Toggle label="Background motion" on={motion} disabled={reduced} onChange={() => change(chosenPart(appearance, { motion: !motion }))} />
        </SettingRow>
      </div>
    </div>
  )
}

interface ThemeProps {
  appearance: Appearance | null
  saved: readonly Theme[]
  onChoose: (next: Appearance) => void
  onSave: (next: Theme[]) => void
  onUndo: () => void
  /** Phones have no sidebars. */
  sidebarShown?: boolean
}

/** A row of tiles as one listbox: the arrows, Home and End move along it, Escape ends the preview. */
function Tiles({ children }: { children: ReactNode }) {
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
      aria-label="Theme"
      aria-orientation="horizontal"
      className="theme-grid grid gap-3"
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

function Tile({ name, title, selected, first = false, onPreview, onChoose, onForget, children }: {
  name: string
  title: string
  selected: boolean
  /** Takes the row's focus when nothing in it is chosen. */
  first?: boolean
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
      className="group flex min-w-0 cursor-pointer flex-col items-center gap-1 outline-none"
    >
      <span
        className={cn(
          "pointer-events-none flex h-14 w-full overflow-hidden outline-offset-2 group-focus-visible:outline-2 group-focus-visible:outline-sea",
          "relative", selected ? "outline-1 outline-sea" : "group-hover:brightness-110"
        )}
      >
        {children}
      </span>
      <span className={cn("flex max-w-full items-center gap-1 text-label", selected ? "font-medium text-foreground" : "text-muted-foreground")}>
        {selected ? <CheckIcon aria-hidden className="size-3 shrink-0" /> : null}
        <span className="truncate">{title === "Classic" ? title : name}</span>
      </span>
    </div>
  )
}

/**
 * A theme in small, in the mode the window wears: its chrome down the left, glass with the palette's light through it
 * or solid, and a pane with its background, a line of text and the accent's mark.
 */
function Miniature({ mode, sidebar }: { mode: Theme["dark"]; sidebar: SidebarLook }) {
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
        <span className="background-tile flex-1" />
      </span>
    </span>
  )
}
