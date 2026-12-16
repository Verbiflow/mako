import { useRailProjects, setProjectHidden } from "@/state/rail-projects"
import { useEffect, useState, type ReactNode } from "react"
import { toast } from "sonner"
import { ChevronLeftIcon, ChevronRightIcon, EyeIcon } from "lucide-react"
import type { ProjectSettingsView } from "@mako/host/contracts/project-settings"
import type { ProjectAppSetup } from "@mako/host/contracts/project-app"
import type { WorktreeBranch } from "@mako/host/contracts/thread-worktrees"
import { Action, Blank, Chip, Eyebrow, ListCard, ListCardRow, SettingRow, Toggle } from "@/components/ui/kit"
import { handOff, useHandOff } from "@/state/handoff"
import { IfCanChooseFolder, IfCanReveal } from "@/components/ui/machine-gate"
import { tildePath } from "@/lib/project-query"
import { chooseCloneInto, cloneDirectory, loadFound, useOpenProject, useRecentProjects } from "@/state/open-project"
import { SearchSelect } from "@/components/ui/search-select"
import { cn } from "@/lib/utils"
import { AppPart, ProjectState } from "./project-app"
import { EnvironmentSection } from "./project-environment"
import { SetupPage } from "@/components/setup/setup-page"
import { RoomSection } from "@/components/rail/room-section"
import { desktop } from "@/state/desktop"
import { prefsStore, setPref, usePrefs } from "@/state/prefs"
import {
  PROJECT_SETUP_PART,
  projectSettingsStore,
  readProjectSettings,
  saveProjectBase,
  useProjectGroups,
  useProjectSettingsChoice,
} from "@/state/project-settings"
import { threadAppDriver } from "@/state/thread-app"
import { openCloudAccess } from "@/state/cloud-access"
import { ProjectAvatar, ProjectIconTile } from "@/components/rail/rail-avatars"
import { GENERATED_ICONS, generatedIconFor, isGeneratedIconId, projectIdentity } from "@/lib/project-icons"
import { chooseProjectIconFor, useChosenProjectIcon, useProjectIcon } from "@/state/repo-avatars"
import { readWorktreeBranches } from "@/state/worktrees"
import { localWords } from "@mako/protocol/computer-words"

const HOME = /^\/(?:Users|home)\/[^/]+(?=\/)/
const shortPath = (path: string) => path.replace(HOME, "~")
const folderName = (path: string) => path.split("/").filter(Boolean).at(-1) ?? path

export function ProjectsSection() {
  const chosen = useProjectSettingsChoice((state) => state.chosen)
  return chosen ? (
    <ProjectPage key={chosen} root={chosen} onBack={() => projectSettingsStore.set({ chosen: undefined })} />
  ) : (
    <ProjectList onOpen={(root) => projectSettingsStore.set({ chosen: root })} />
  )
}

/* ------------------------------------------------------------------ */
/* Every project                                                       */
/* ------------------------------------------------------------------ */

function ProjectList({ onOpen }: { onOpen: (root: string) => void }) {
  const { active, hidden } = useProjectGroups()
  const setups = useAppStates([...active, ...hidden])
  return (
    <div className="flex flex-col gap-7">
      <p className="text-ui leading-relaxed text-muted-foreground">
        Each project’s folder, where its new Threads start, how its app installs, runs and gets checked, what each place has for it, and the GitHub repository its cloud Threads use.
      </p>
      <IfCanChooseFolder>
        <CloneInto />
      </IfCanChooseFolder>
      <section className="flex flex-col gap-2" data-projects="active">
        <Eyebrow>Active</Eyebrow>
        {active.length ? (
          <ListCard className="px-0">
            {active.map((root) => <ProjectRow key={root} root={root} setup={setups[root]} onOpen={() => onOpen(root)} />)}
          </ListCard>
        ) : (
          <div className="bg-raised">
            <Blank title="No projects yet" body="Start a Thread in a project folder and it shows up here." />
          </div>
        )}
      </section>
      {hidden.length ? (
        <section className="flex flex-col gap-2" data-projects="hidden">
          <div className="flex items-baseline gap-3">
            <Eyebrow>Hidden</Eyebrow>
            <span className="min-w-0 truncate text-label text-faint">Kept out of the sidebar. Working in one brings it back.</span>
          </div>
          <ListCard className="px-0">
            {hidden.map((root) => <ProjectRow key={root} root={root} setup={setups[root]} hidden onOpen={() => onOpen(root)} />)}
          </ListCard>
        </section>
      ) : null}
      <RoomSection />
    </div>
  )
}

/** Each project's app as its row says it: read once per project the list shows. */
function useAppStates(roots: readonly string[]): Record<string, ProjectAppSetup | null> {
  const [setups, setSetups] = useState<Record<string, ProjectAppSetup | null>>({})
  const key = roots.join("\n")
  useEffect(() => {
    const setup = threadAppDriver()?.setup
    if (!setup) return
    let live = true
    for (const root of key ? key.split("\n") : [])
      void setup(root).then(
        (found) => live && setSetups((current) => ({ ...current, [root]: found })),
        () => live && setSetups((current) => ({ ...current, [root]: null })),
      )
    return () => { live = false }
  }, [key])
  return setups
}

function ProjectRow({ root, setup, hidden = false, onOpen }: { root: string; setup: ProjectAppSetup | null | undefined; hidden?: boolean; onOpen: () => void }) {
  return (
    <div className="group flex items-center transition-colors duration-100 hover:bg-fill-hover">
      <button
        type="button"
        data-project-row={folderName(root)}
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-center gap-3 py-3 pl-4 text-left"
      >
        <ProjectAvatar name={folderName(root)} folder={root} className={cn("size-5", hidden && "opacity-60")} />
        <span className={cn("min-w-0 flex-1", hidden && "opacity-60")}>
          <span className="block truncate text-ui font-medium text-foreground">{folderName(root)}</span>
          <span className="mt-0.5 block truncate text-label text-faint">{shortPath(root)}</span>
        </span>
        {threadAppDriver()?.setup ? <ProjectState setup={setup} /> : null}
      </button>
      {hidden ? (
        <Action size="xs" className="mr-1 text-muted-foreground" data-project-show={folderName(root)} onClick={() => setProjectHidden(root, false)}>
          <EyeIcon />
          Show
        </Action>
      ) : null}
      <button type="button" tabIndex={-1} aria-hidden onClick={onOpen} className="flex self-stretch items-center pr-4 pl-2">
        <ChevronRightIcon className="size-3.5 shrink-0 text-faint transition-colors duration-100 group-hover:text-muted-foreground" />
      </button>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* One project                                                         */
/* ------------------------------------------------------------------ */

function ProjectPage({ root, onBack }: { root: string; onBack: () => void }) {
  const [settings, setSettings] = useState<ProjectSettingsView | null>(null)
  useEffect(() => {
    let live = true
    void readProjectSettings(root).then((next) => live && setSettings(next), () => live && setSettings(null))
    return () => { live = false }
  }, [root])
  return <ProjectPageView root={root} settings={settings} onBack={onBack} onSaved={setSettings} />
}

/** One project's page as read: `settings` null until the host answers, or on a Mako that keeps none. */
export function ProjectPageView({ root, settings, onBack, onSaved }: { root: string; settings: ProjectSettingsView | null; onBack: () => void; onSaved: (next: ProjectSettingsView) => void }) {
  const hidden = useRailProjects().hiddenProjects.includes(root)
  return (
    <div className="flex flex-col gap-8" data-project-page={folderName(root)}>
      <div>
        <Action size="xs" className="-ml-1.5 mb-3 text-faint" onClick={onBack}>
          <ChevronLeftIcon />
          All projects
        </Action>
        <div className="flex items-center gap-2.5">
          <ProjectAvatar name={folderName(root)} folder={root} className="size-6" />
          <h3 className="min-w-0 truncate text-title font-semibold text-foreground">{folderName(root)}</h3>
          {hidden ? (
            <>
              <Chip>Hidden</Chip>
              <Action size="xs" className="text-muted-foreground" data-project-unhide onClick={() => setProjectHidden(root, false)}>
                Show in the sidebar
              </Action>
            </>
          ) : null}
        </div>
      </div>

      <Part title="Folder">
        <ListCardRow>
          <div className="flex items-center gap-3">
            <code className="min-w-0 flex-1 truncate font-mono text-label text-foreground" title={root}>{shortPath(root)}</code>
            <IfCanReveal>
              <Action size="xs" className="text-muted-foreground" data-project-action="reveal" onClick={() => void desktop.revealPath(root)}>
                Show in Finder
              </Action>
            </IfCanReveal>
            <Action size="xs" className="text-muted-foreground" data-project-action="copy-path" onClick={() => void navigator.clipboard.writeText(root).then(() => toast("Path copied"))}>
              Copy path
            </Action>
            <Action size="xs" className="text-muted-foreground" onClick={() => void desktop.openInEditor(root, prefsStore.get().externalEditor)}>
              Open in editor
            </Action>
          </div>
          <p className="mt-1 text-label text-faint">Mako names the project after its folder.</p>
        </ListCardRow>
      </Part>

      <IconPart root={root} />
      <StartsFrom root={root} settings={settings} onSaved={onSaved} />
      <AppPart root={root} />
      <EnvironmentSection root={root} />
      <section id={PROJECT_SETUP_PART} className="flex scroll-mt-9 flex-col gap-3" data-project-part="Setup">
        <h3 className="text-ui font-medium">Setup</h3>
        <SetupPage folder={root} />
      </section>
      <Cloud root={root} settings={settings} />
    </div>
  )
}

/**
 * The project's icon on every surface: Automatic (the repository's own picture, its GitHub owner's, or the icon its
 * name picks) or one of Mako's generated icons, chosen here. The choice follows the account, so a phone shows it too.
 */
function IconPart({ root }: { root: string }) {
  const name = folderName(root)
  const icon = useProjectIcon(name, root)
  const chosen = useChosenProjectIcon(name)
  const picked = isGeneratedIconId(chosen) ? chosen : null
  const automatic = picked ? null : icon
  const words = automatic?.kind === "image" ? (automatic.source === "repository" ? "The picture the repository keeps" : "Its GitHub owner’s picture") : "The icon its name picks, the same on every device"
  const cell = "pressable flex size-9 items-center justify-center transition-colors duration-100 hover:bg-fill-hover aria-checked:bg-fill-selected aria-checked:ring-1 aria-checked:ring-foreground/30"
  return (
    <Part title="Icon">
      <ListCardRow>
        <div role="radiogroup" aria-label="Project icon" data-project-icons className="flex flex-wrap gap-1">
          <button type="button" role="radio" aria-checked={picked === null} data-project-icon-choice="automatic" title={`Automatic: ${words}`} onClick={() => chooseProjectIconFor(name, null)} className={cn(cell, "w-auto gap-2 px-2.5")}>
            <ProjectIconTile icon={picked ? { kind: "generated", icon: generatedIconFor(projectIdentity(name)), chosen: false } : icon} className="size-5" />
            <span className="text-label text-muted-foreground">Automatic</span>
          </button>
          {GENERATED_ICONS.map((each) => (
            <button key={each.id} type="button" role="radio" aria-checked={picked === each.id} aria-label={`Icon: ${each.id}`} data-project-icon-choice={each.id} onClick={() => chooseProjectIconFor(name, each.id)} className={cell}>
              <ProjectIconTile icon={{ kind: "generated", icon: each, chosen: true }} className="size-5" />
            </button>
          ))}
        </div>
        <p className="mt-2 text-label text-faint">{picked ? "Chosen here, on every device signed in to your account." : `Automatic: ${words.charAt(0).toLowerCase()}${words.slice(1)}.`}</p>
      </ListCardRow>
    </Part>
  )
}

/** Where a new Thread's worktree branch starts: Mako's own rule, or a branch the person chose. */
function StartsFrom({ root, settings, onSaved }: { root: string; settings: ProjectSettingsView | null; onSaved: (next: ProjectSettingsView) => void }) {
  const [branches, setBranches] = useState<WorktreeBranch[]>([])
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    void readWorktreeBranches(root).then(setBranches, () => setBranches([]))
  }, [root])
  const choose = (next: string) => {
    const baseBranch = next === "" ? null : next
    if (baseBranch === (settings?.baseBranch ?? null)) return
    setSaving(true)
    void saveProjectBase(root, baseBranch).then(onSaved, (error: Error) => toast("The branch wasn't saved", { description: error.message })).finally(() => setSaving(false))
  }
  const automatic = settings?.automatic
  return (
    <Part title="New Threads">
      <ListCardRow className="py-0 first:pt-0 last:pb-0">
        {!settings ? (
          <SettingRow title="Start from" description="Reading the repository…" />
        ) : !settings.repository ? (
          <SettingRow title="Start from" description="This folder holds several repositories, so a Thread’s worktree starts each one from that repository’s own branch." />
        ) : (
          <SettingRow
            title="Start from"
            warning={settings.missing && settings.baseBranch ? `${settings.baseBranch} isn’t in the repository now, so new Threads start from ${automatic ?? "the folder’s branch"} until it is.` : undefined}
            description="The branch each new Thread’s worktree branches from. Automatic is the folder’s branch, or its upstream when that has newer commits."
          >
            <div data-project-base={settings.baseBranch ?? ""}>
              <SearchSelect
                value={settings.baseBranch ?? ""}
                label="Start new Threads from"
                searchPlaceholder="Search branches"
                className="w-56"
                disabled={saving}
                allowCustom
                customDetail="Start from this branch"
                options={[
                  { value: "", label: "Automatic", detail: automatic ? `${automatic} now` : undefined },
                  ...branches.filter((branch) => branch.name !== settings.baseBranch).map((branch) => ({ value: branch.name, label: branch.name, detail: branch.remote ? "Remote branch" : undefined })),
                  ...settings.baseBranch ? [{ value: settings.baseBranch, label: settings.baseBranch }] : [],
                ]}
                onChange={choose}
              />
            </div>
          </SettingRow>
        )}
      </ListCardRow>
    </Part>
  )
}

/** The GitHub repository the project's cloud Threads and automations run against: its `origin`. */
function Cloud({ root, settings }: { root: string; settings: ProjectSettingsView | null }) {
  const handOffSettings = useHandOff((store) => store.settings)
  useEffect(() => {
    void handOff.loadSettings()
  }, [])
  if (!settings) return null
  const cloud = settings.cloud
  // Kept for this project unless the person opted it out, while they keep cloud checkpoints at all.
  const checkpoints = handOffSettings?.checkpoints === true && !handOffSettings.unavailable
  return (
    <Part title="Cloud">
      <ListCardRow>
        <div className="flex items-center gap-3">
          <span className="min-w-0 flex-1">
            <span className="block text-ui font-medium text-foreground">GitHub repository</span>
            <span className="mt-0.5 block text-label leading-relaxed text-muted-foreground">
              {cloud ? "Cloud Threads and automations of this project clone it. Mako reads it from the folder’s origin." : localWords("The folder’s origin isn’t on GitHub, so its Threads run on this Mac only.")}
            </span>
          </span>
          {cloud ? (
            <Action size="sm" tone="ghost" className="font-mono text-label" data-project-cloud={cloud} onClick={() => void desktop.openUrl(`https://github.com/${cloud}`)}>
              {cloud}
            </Action>
          ) : null}
        </div>
      </ListCardRow>
      {cloud ? (
        <ListCardRow>
          <div className="flex items-center gap-3">
            <span className="min-w-0 flex-1">
              <span className="block text-ui font-medium text-foreground">Cloud access</span>
              <span className="mt-0.5 block text-label leading-relaxed text-muted-foreground">AWS, Google Cloud, Azure and Vault roles your account's cloud Threads sign in as, with 15-minute credentials. Set once for the account; a connection can be kept to this project.</span>
            </span>
            <Action size="sm" tone="tonal" data-project-cloud-access onClick={() => openCloudAccess()}>
              Open
            </Action>
          </div>
        </ListCardRow>
      ) : null}
      {cloud && checkpoints ? (
        <ListCardRow className="flex items-center justify-between gap-6" data-project-checkpoints>
          <span className="min-w-0 flex-1">
            <span className="block text-ui font-medium text-foreground">Cloud checkpoints</span>
            <span className="mt-0.5 block text-label leading-relaxed text-muted-foreground">
              {localWords("Its Threads' unpushed work is kept in your account, so Continue in the cloud goes on from it while this Mac is off. Turned off, this project's checkpoints are deleted and its Threads continue from GitHub.")}
            </span>
          </span>
          <Toggle
            label="Keep cloud checkpoints of this project"
            on={!handOffSettings.checkpointsOff?.includes(root)}
            onChange={() => void handOff.change({ project: { folder: root, checkpoints: Boolean(handOffSettings.checkpointsOff?.includes(root)) } })}
          />
        </ListCardRow>
      ) : null}
    </Part>
  )
}

/* ------------------------------------------------------------------ */
/* Pieces                                                              */
/* ------------------------------------------------------------------ */

function Part({ title, hint, action, children }: { title: string; hint?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2" data-project-part={title}>
      <div className="flex min-h-6 items-center gap-3">
        <Eyebrow>{title}</Eyebrow>
        {hint ? <span className="min-w-0 truncate text-label text-faint">{hint}</span> : null}
        <span className="flex-1" />
        {action}
      </div>
      <ListCard>{children}</ListCard>
    </section>
  )
}

/** Where Open project clones and makes projects: a folder of the person's, or where most recent projects sit. */
function CloneInto() {
  const chosen = usePrefs((prefs) => prefs.cloneInto)
  const home = useOpenProject((state) => state.home)
  const recent = useRecentProjects()
  useEffect(() => {
    void loadFound()
  }, [])
  const folder = chosen ?? cloneDirectory(recent)
  return (
    <ListCard>
        <SettingRow
          title="Clone into"
          description={`${folder ? tildePath(folder, home) : "Your home folder"}${chosen ? "" : ", where most of your recent projects are"}. Open project clones GitHub repositories and makes new projects here.`}
        >
          <div className="flex shrink-0 items-center gap-2">
            {chosen ? (
              <Action tone="ghost" size="sm" onClick={() => setPref("cloneInto", undefined)}>
                Use recent projects' folder
              </Action>
            ) : null}
            <Action tone="tonal" size="sm" data-clone-into onClick={() => void chooseCloneInto()}>
              Choose…
            </Action>
          </div>
        </SettingRow>
    </ListCard>
  )
}
