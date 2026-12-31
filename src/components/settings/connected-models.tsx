import { useState } from "react"
import { ChevronRightIcon, SearchIcon, XIcon } from "lucide-react"
import { AnchoredPopover, AnchoredTitle } from "@/components/ui/anchored"
import { Action, IconAction } from "@/components/ui/kit"
import { pressedAnchor } from "@/lib/pressed-anchor"
import { openSettings } from "@/lib/open-settings"
import type { ModelConnectionView } from "@mako/host/contracts/model-connections"

export function ConnectedModels({ connection }: { connection: ModelConnectionView }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Action size="xs" onClick={() => setOpen(true)} aria-label={`View ${connection.name} models`}>
        View models <ChevronRightIcon />
      </Action>
      {open ? <SavedModels connection={connection} onClose={() => setOpen(false)} /> : null}
    </>
  )
}

function SavedModels({ connection, onClose }: { connection: ModelConnectionView; onClose: () => void }) {
  const [anchor] = useState(pressedAnchor)
  const [query, setQuery] = useState("")
  const term = query.trim().toLowerCase()
  const shown = connection.models.filter(({ id, name }) => !term || `${name ?? ""} ${id}`.toLowerCase().includes(term))
  return (
    <AnchoredPopover open onOpenChange={(open) => { if (!open) onClose() }} anchor={anchor} align="end" className="max-h-[min(36rem,88vh)] w-[min(28rem,calc(100vw-24px))] gap-3 p-4">
      <header className="flex items-center justify-between gap-2">
        <AnchoredTitle className="truncate">{connection.name}</AnchoredTitle>
        <IconAction label="Close" onClick={onClose}><XIcon /></IconAction>
      </header>
      <p className="text-label text-muted-foreground">
        {connection.enabled ? "Saved on this device" : "Off · Saved on this device"} · {connection.models.length} {connection.models.length === 1 ? "model" : "models"}
      </p>
      <label className="flex h-8 shrink-0 items-center gap-2 bg-surface px-2">
        <SearchIcon className="size-3.5 text-faint" />
        <input aria-label="Search saved models" placeholder="Search saved models" className="min-w-0 flex-1 text-ui outline-none" value={query} onChange={(event) => setQuery(event.target.value)} />
      </label>
      <ul className="min-h-0 overflow-y-auto">
        {shown.map(({ id, name }) => (
          <li key={id} className="py-1.5 text-ui wrap-anywhere">
            {name || id}
            {name && name !== id ? <p className="text-label text-muted-foreground">{id}</p> : null}
          </li>
        ))}
        {!shown.length ? <li className="text-ui text-muted-foreground">{term ? "No matching models." : "No saved models."}</li> : null}
      </ul>
      <Action size="xs" tone="tonal" className="self-end" onClick={() => { onClose(); openSettings("models#your-models") }}>Open Models</Action>
    </AnchoredPopover>
  )
}
