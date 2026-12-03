import { useEffect, type ComponentProps } from "react"
import { openProjectCode, paletteCode } from "@/desk/pieces"
import type { CommandPalette } from "./command-palette"
import { useOpenProject } from "@/state/open-project"
import "./palette-keys"

const ASKS = ["mako:palette", "mako:quick-open"] as const
/** What asked for the palette before its code was here, said again to it once it's listening. */
let asked: CustomEvent | undefined

/**
 * The command palette once its code is here. A chord or a button that asks for it sooner (`mako:palette`,
 * `mako:quick-open`) reads the code and is said again to the palette as it mounts, so the first ask opens it as every
 * later one does.
 */
export function CommandPaletteSlot(props: ComponentProps<typeof CommandPalette>) {
  const code = paletteCode.use()
  useEffect(() => {
    if (code) return
    const ask = (event: Event) => {
      asked = new CustomEvent(event.type, { detail: event instanceof CustomEvent ? event.detail : undefined })
      void paletteCode.read().catch(() => undefined)
    }
    for (const name of ASKS) window.addEventListener(name, ask)
    return () => {
      for (const name of ASKS) window.removeEventListener(name, ask)
    }
  }, [code])
  // After the palette's own listener is in: a child's effects run before its parent's.
  useEffect(() => {
    if (!code || !asked) return
    const event = asked
    asked = undefined
    window.dispatchEvent(event)
  }, [code])
  return code ? <code.CommandPalette {...props} /> : null
}

/** Open project, from the first time it's asked to open (`openProjectPalette`). */
export function OpenProjectPaletteSlot() {
  const open = useOpenProject((state) => state.open)
  const code = openProjectCode.use()
  if (open && !code) void openProjectCode.read().catch(() => undefined)
  return code ? <code.OpenProjectPalette /> : null
}
