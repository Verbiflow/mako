import { createContext, use } from "react"
import { ArrowDownIcon } from "lucide-react"
import { versionOf, type ShownVersions } from "@/lib/shown-versions"

/** The transcript's versions of what `show` named (`shownVersions`), and the timeline's jump to a turn. */
export interface ShownVersionsValue {
  versions: ShownVersions
  jump(exchangeId: string): void
}

const NONE: ShownVersionsValue = { versions: new Map(), jump: () => undefined }
export const ShownVersionsContext = createContext<ShownVersionsValue>(NONE)

/**
 * Under what `show` showed by name: its name and version, and on an earlier version, the newest one's, which jumps to
 * the turn that showed it. Only a named show reads the transcript's versions, so nothing else draws again as it grows.
 */
export function ShownVersion({ name, call }: { name: string; call: string }) {
  const { versions, jump } = use(ShownVersionsContext)
  const shown = versionOf(versions, name, call)
  if (!shown) return null
  const { newer } = shown
  return (
    <div data-shown-version={`${name}@${shown.version}`} className="flex min-w-0 items-center gap-x-1.5 text-label text-faint">
      <span className="min-w-0 truncate">{name}</span>
      <span className="shrink-0 tabular">· v{shown.version}</span>
      {newer ? (
        <button
          type="button"
          data-shown-newer={newer.version}
          onClick={() => jump(newer.exchangeId)}
          className="pressable flex h-6 shrink-0 items-center gap-1 px-1.5 text-label text-faint hover:bg-fill-hover hover:text-foreground"
        >
          <ArrowDownIcon aria-hidden className="size-3.5" />
          <span className="tabular">v{newer.version} is newer</span>
        </button>
      ) : null}
    </div>
  )
}
