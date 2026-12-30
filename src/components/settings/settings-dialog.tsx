import { useEffect, useRef, useState } from "react"
import { Dialog as DialogPrimitive } from "radix-ui"
import { ArrowLeftIcon, FileCodeIcon } from "lucide-react"
import { cn } from "@/lib/utils"
import { useUpdates } from "@/state/updates"
import { openSettingsFile } from "@/state/project-settings"
import { sectionForLink, type SettingsSection } from "@/components/settings/sections/manifest"
import { SettingsPanes } from "@/components/settings/settings-panes"
import { section as agents } from "@/components/settings/sections/agents"
import { section as usage } from "@/components/settings/sections/usage"
import { section as appearance } from "@/components/settings/sections/appearance"
import { section as keyboard } from "@/components/settings/sections/keyboard"
import { section as account } from "@/components/settings/sections/account"
import { section as rules } from "./sections/memory"
import { section as tools } from "./sections/tools"
import { section as projects } from "./sections/projects"
import { section as git } from "./sections/git"
import { section as storage } from "./sections/storage"
import { generalPage, integrationsPage, maintenancePage, modelsPage, skillsPage } from "@/components/settings/sections/pages"
import { WindowBackdrop } from "@/components/ui/window-backdrop"

const SECTIONS: readonly SettingsSection[] = [
  agents,
  modelsPage,
  usage,
  rules,
  skillsPage,
  tools,
  generalPage,
  appearance,
  keyboard,
  projects,
  git,
  integrationsPage,
  account,
  storage,
  maintenancePage,
]

// Bare links to former pages open the controls they named, even when those sit below another section.
const anchors = new Map([
  ["fins", "fins"], ["notifications", "notifications"], ["transcript", "conversation"],
  ["native-authoring", "hooks-and-commands"], ["history", "earlier-versions"],
  ["simulators", "simulators"], ["api", "api-keys"], ["api-keys", "api-keys"],
  ["cloud-access", "cloud-access"], ["plugins", "ui-extensions"], ["storage", "storage"],
  ["diagnostics", "diagnostics"], ["worktrees", "worktrees"], ["commits", "commit-messages"],
  ["privacy", "send-mako"], ["editor", "open-files-with"],
])

function settingTarget(link: string) {
  const anchor = link.split("#")[1] ?? anchors.get(link)
  if (anchor === "skills-and-hooks") return "skills"
  if (anchor === "rules-and-memory" || anchor === "git" || anchor === "projects") return undefined
  return anchor
}

/** Every section, in the nav's order: what the palette lists of Settings (`useSettingsItems`). */
export const SETTINGS_SECTIONS: readonly SettingsSection[] = SECTIONS

/**
 * Settings takes the whole window, the way a preferences page does: its own
 * title strip with the way back, a grouped nav with a search-as-index, and
 * one section at a time in a readable column. The desk is not behind a
 * scrim; it is simply not in the way. Radix still owns Escape and the focus
 * trap, and the first Escape clears a non-empty search instead of closing, or
 * puts back a field mid-edit that takes it (`data-takes-escape`).
 */
export function SettingsDialog({
  open,
  section,
  onOpenChange,
  onSectionChange,
}: {
  open: boolean
  section: string
  onOpenChange: (open: boolean) => void
  onSectionChange: (id: string) => void
}) {
  const [query, setQuery] = useState("")
  const version = useUpdates((state) => state.version)
  const searchRef = useRef<HTMLInputElement>(null)

  // A deep link may name a setting or a group within its section, as `git#depth` or `git#commit-messages`.
  const anchor = settingTarget(section)
  const active = sectionForLink(SECTIONS, section) ?? SECTIONS[0]
  // Each time Settings is asked for, the setting it names is lit again, even the one already shown.
  const [askedAt, setAskedAt] = useState(() => performance.now())
  useEffect(() => {
    const asked = () => {
      setQuery("")
      setAskedAt(performance.now())
    }
    window.addEventListener("mako:settings", asked)
    return () => window.removeEventListener("mako:settings", asked)
  }, [])

  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) setQuery("")
        onOpenChange(next)
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content
          aria-describedby={undefined}
          onEscapeKeyDown={(event) => {
            if (event.target instanceof Element && event.target.closest("[data-takes-escape]")) {
              event.preventDefault()
              return
            }
            if (!query) return
            event.preventDefault()
            setQuery("")
          }}
          onKeyDown={(event) => {
            if (event.key === "f" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault()
              searchRef.current?.focus()
            }
          }}
          className={cn(
            "fixed inset-0 z-40 isolate flex flex-col bg-shell text-foreground outline-hidden",
            "data-open:animate-in data-open:fade-in-0 data-open:duration-150",
            "data-closed:animate-out data-closed:fade-out-0 data-closed:duration-100"
          )}
        >
          <DialogPrimitive.Title className="sr-only">Settings</DialogPrimitive.Title>
          {/* Settings is a window of its own over the desk: glass shows the background here too, so a theme chosen
              below is seen whole as it's chosen. */}
          <WindowBackdrop paused />
          <header className="drag-region window-controls-clear flex h-[38px] shrink-0 items-center">
            <div className="window-inset flex h-full w-56 shrink-0 items-center pr-2">
              <DialogPrimitive.Close className="pressable no-drag flex h-7 items-center gap-1.5 px-2 text-ui text-muted-foreground transition-colors duration-100 hover:bg-fill-hover hover:text-foreground">
                <ArrowLeftIcon className="size-3.5" />
                Back
              </DialogPrimitive.Close>
            </div>
            <p className="flex-1 truncate px-4 text-ui text-faint">Settings</p>
          </header>

          <SettingsPanes
            sections={SECTIONS}
            active={active}
            query={query}
            onQuery={setQuery}
            onSectionChange={onSectionChange}
            searchRef={searchRef}
            asked={open ? { anchor, at: askedAt } : undefined}
            foot={
              <>
                <button
                  type="button"
                  data-settings-file
                  title="Opens preferences.json, where Mako keeps the settings that follow you between devices, in your editor"
                  onClick={() => void openSettingsFile()}
                  className="pressable flex h-7 items-center gap-2 px-2 text-label text-faint transition-colors duration-100 hover:bg-fill-hover hover:text-foreground"
                >
                  <FileCodeIcon className="size-3.5" />
                  Open settings file
                </button>
                <p className="px-2 text-label text-faint">
                  {version ? `Mako ${version}` : "Mako"}
                </p>
              </>
            }
          />
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
