import { sectionForLink } from "@/components/settings/sections/manifest"
import { useEffect, useMemo, useState } from "react"
import { SettingsPanes } from "@/components/settings/settings-panes"
import type { ScreenRoute } from "./route"
import { webSettingsSections } from "./settings-sections"
import { SetupScreen } from "./setup-screen"
import { onSettingsSectionAsked, takeAskedSettingsSection } from "./settings-asked"

/** The desk's own routes for its pane: Settings, and a project's Setup opened from it. */
export type DeskSettingsRoute = Extract<ScreenRoute, { kind: "settings" | "setup" }>

/**
 * The pane a laptop's browser keeps Settings in: the desktop's own Settings panes (a grouped nav with its search, one
 * section at a time), holding what a browser can reach (`webSettingsSections`); and a project's Setup drawn there at
 * the desk's width, so an agent's ask has the same place to go as on the desk.
 */
export default function DeskSettings({ route, open }: { route: DeskSettingsRoute; open: (next: ScreenRoute) => void }) {
  if (route.kind === "setup") return <SetupScreen project={route.project} onBack={() => open({ kind: "settings" })} desk />
  // An address naming a section (`settings/usage`, a phone's Usage screen opened here) opens at it.
  return <DeskSettingsPanes open={open} named={route.section} />
}

/** The part of an asked-for section after "#", as `SettingsPanes` lights it. */
function anchorOf(asked: string | undefined): { anchor: string; at: number } | undefined {
  const anchor = asked?.split("#")[1]
  return anchor ? { anchor, at: performance.now() } : undefined
}

function DeskSettingsPanes({ open, named }: { open: (next: ScreenRoute) => void; named: string | undefined }) {
  const sections = useMemo(() => webSettingsSections((project) => open({ kind: "setup", project })), [open])
  // A section asked for by name opens here as on the desk: its id or an id merged into it, the part after "#" a group.
  const resolve = (asked: string | undefined) => (asked === undefined ? undefined : sectionForLink(sections, asked)?.id)
  const [first] = useState(() => takeAskedSettingsSection())
  const [section, setSection] = useState(() => resolve(first) ?? resolve(named) ?? sections[0]!.id)
  // A newly named one moves the panes once; choosing another section after is the person's.
  const [lastNamed, setLastNamed] = useState(named)
  if (named !== lastNamed) {
    setLastNamed(named)
    const id = resolve(named)
    if (id) setSection(id)
  }
  // The setting the link names after "#", lit once its section is drawn, and again each time it's asked for.
  const [asked, setAsked] = useState(() => anchorOf(first))
  useEffect(() => onSettingsSectionAsked((next) => {
    takeAskedSettingsSection()
    const id = resolve(next)
    if (id) setSection(id)
    setAsked(anchorOf(next))
  }))
  const [query, setQuery] = useState("")
  const active = sections.find((entry) => entry.id === section) ?? sections[0]!
  return (
    <div data-desk-settings className="flex min-h-0 flex-1 flex-col bg-shell">
      <SettingsPanes sections={sections} active={active} query={query} onQuery={setQuery} onSectionChange={(id) => { setSection(id); setAsked(undefined) }} asked={asked} />
    </div>
  )
}
