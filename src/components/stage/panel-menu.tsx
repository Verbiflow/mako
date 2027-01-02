import { EllipsisIcon, MonitorIcon, PackageIcon } from "lucide-react"
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu"

/** Keep the occasional panels reachable by name even when they have no activity to report. */
export function PanelMenu({ control, setup }: { control?: () => void; setup?: () => void }) {
  if (!control && !setup) return null
  return (
    <Menu modal={false}>
      <MenuTrigger asChild>
        <button type="button" aria-label="More panels" title="More panels" className="pressable flex size-7 items-center justify-center text-muted-foreground hover:bg-fill-hover hover:text-foreground">
          <EllipsisIcon className="size-4" />
        </button>
      </MenuTrigger>
      <MenuContent align="end">
        {control ? <MenuItem onSelect={control}><MonitorIcon />Control<span className="ml-auto pl-3 text-label text-muted-foreground">Browser or app</span></MenuItem> : null}
        {setup ? <MenuItem onSelect={setup}><PackageIcon />Setup<span className="ml-auto pl-3 text-label text-muted-foreground">Thread environment</span></MenuItem> : null}
      </MenuContent>
    </Menu>
  )
}
