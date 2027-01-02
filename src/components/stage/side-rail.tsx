import { PanelMenu } from "./panel-menu"
import { activeAcp, useAcp } from "@/state/acp"
import { SideTab, SideTabs } from "@/components/stage/side-tab"
import { formatChord } from "@/extend/commands"
import type { SurfaceDefinition } from "@/extend/surfaces"
import { stage } from "@/state/stage"

/**
 * The right panel's top: one 40px bar of icon tabs, a surface each in a stable order within a Thread, the open one on a quiet fill with
 * its name after its icon. A tab carries a small count where it asks for the eye (files changed, pull requests open,
 * who needs the person) or a dot (a live control); its name and key (⌘⇧2 onwards, the surfaces' order) are its tooltip. The open surface's few
 * controls (`actions`) stand at the bar's end. What a tab opens fills the panel under it. What's read at length (a diff, a file) opens as a tab, on purpose.
 */
export function SideRail({ surfaces, activeId, overview = false }: { surfaces: SurfaceDefinition[]; activeId: string; overview?: boolean }) {
  const folder = useAcp((state) => Boolean(activeAcp(state)?.cwd))
  // The shortcut belongs to the registration, even when Overview comes first or another tab is hidden.
  const tabs = surfaces.map((surface, index) => ({ surface, index }))
  if (overview) tabs.sort((a, b) => Number(b.surface.id === "agents") - Number(a.surface.id === "agents"))
  const Actions = surfaces.find((surface) => surface.id === activeId)?.actions
  return (
    <SideTabs label="Right rail" actions={<>
      {Actions ? <Actions /> : null}
      <PanelMenu
        control={surfaces.some((surface) => surface.id === "control") ? () => stage.open("control") : undefined}
        setup={folder && surfaces.some((surface) => surface.id === "setup") ? () => stage.open("setup") : undefined}
      />
    </>}>
      {tabs.map(({ surface, index }) => (
        <SideRow key={surface.id} surface={surface} active={surface.id === activeId} keys={index < 8 ? formatChord(`mod+shift+${index + 2}`) : undefined} />
      ))}
    </SideTabs>
  )
}

/** A hook of each surface's own runs here, so a surface comes and goes without the list's order of hooks moving. */
function SideRow({ surface, active, keys }: { surface: SurfaceDefinition; active: boolean; keys?: string[] }) {
  const offered = useOffered(surface)
  const label = useLabel(surface)
  if (!offered && !active) return null
  const Reading = surface.reading
  return (
    <SideTab
      label={label}
      icon={surface.icon}
      keys={keys}
      active={active}
      data-surface-id={surface.id}
      reading={Reading ? <Reading /> : null}
      onClick={() => stage.open(surface.id)}
    />
  )
}

const always = () => true

function useOffered(surface: SurfaceDefinition): boolean {
  return (surface.useOffered ?? always)()
}

function useLabel(surface: SurfaceDefinition): string {
  const named = (surface.useLabel ?? never)()
  return named ?? surface.label
}

const never = () => undefined
