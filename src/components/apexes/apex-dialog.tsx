import { personNow, type Origin } from "@/state/screen-origin"
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react"
import { APEX_NAME_CHARS, descriptionRefusal } from "@mako/host/contracts/apexes"
import { CheckIcon, ChevronDownIcon } from "lucide-react"
import type { FinTarget } from "@mako/host/contracts/fin-tuning"
import { TargetPicker } from "@/components/settings/fin-rules"
import { FileIcon } from "@/components/ui/file-icon"
import { Menu, MenuContent, MenuItem, MenuLabel, MenuTrigger } from "@/components/ui/menu"
import { AnchoredPopover, AnchoredTitle } from "@/components/ui/anchored"
import { Action, FIELD, Keys } from "@/components/ui/kit"
import { ApexMark } from "@/components/ui/apex-mark"
import { DescriptionCount, DescriptionField } from "@/components/apexes/description-field"
import { formatChord } from "@/extend/commands"
import { AREA_LABEL, gatheredWords, sizingLine } from "@/lib/apex-sizing"
import { useHarnessIdentity } from "@/lib/harness-label"
import { cn } from "@/lib/utils"
import { acp } from "@/state/acp"
import { acpStore } from "@/state/acp-state"
import { confirmStore } from "@/state/confirm"
import { closeApexDialog, confirmMoveIn, createApex, draftApexDescription, moveIntoApex, promoteToApex, useApexDialog } from "@/state/apexes"
import { promoteApexFolder } from "@/state/apex-places"
import { draftForCluster, muteCluster, quietApexSuggestion } from "@/state/routing"
import { useHarnessOrder } from "@/state/harness-order"
import { useRecentProjects } from "@/state/open-project"
import { useProviders } from "@/state/providers"
import { useSession } from "@/state/session"
import { useWorktrees } from "@/state/worktrees"
import { useThreads } from "@/state/thread-store"

/**
 * New Apex, Make this an Apex, and Promote folder to Apex: a name, its folder, the area it owns, and the harness and
 * model it starts on. No kinds: its description says what it's for, and the Apex writes the lasting parts of it into
 * its rules and plan at its first task. An Apex owns an ongoing area; a one-off task is a Thread, which leads Fins as
 * well, and the form says so with examples from the person's own projects. Making one runs no turn: it opens for the
 * person's first task. Keyboard first: the name has focus, ⌘↩ makes it, Escape leaves. It opens at what asked for it
 * (New Apex, a menu's row), with the desk still there.
 */
export function ApexDialog() {
  const open = useApexDialog((state) => state.open)
  const anchor = useApexDialog((state) => state.anchor)
  return (
    <AnchoredPopover
      open={open !== null}
      onOpenChange={(next) => (next ? undefined : closeApexDialog())}
      anchor={anchor}
      data-apex-dialog={open?.mode}
      className="max-h-[min(44rem,calc(100vh-4rem))] w-[min(36rem,calc(100vw-24px))]"
      // Moving a Thread in from another project asks first, in a confirmation of its own: a press there isn't outside.
      onInteractOutside={(event) => { if (confirmStore.get().request) event.preventDefault() }}
    >
      {open?.mode === "new" ? (
        <NewApex {...(open.folder && { folder: open.folder })} {...(open.cluster && { cluster: open.cluster })} {...(open.suggestion && { suggestion: open.suggestion })} {...(open.name && { named: open.name })} />
      ) : open?.mode === "promote" ? (
        <PromoteApex conversation={open.conversation} name={open.name} {...(open.suggestion && { suggestion: open.suggestion })} />
      ) : open?.mode === "promote-folder" ? (
        <NewApex named={open.folder.name} {...(open.folder.project && { folder: open.folder.project })} gathering={open.folder} />
      ) : null}
    </AnchoredPopover>
  )
}

function Heading({ title, line }: { title: string; line?: string }) {
  return (
    <div className={cn("flex gap-3 px-5 pt-5 pb-4", line ? "items-start" : "items-center")}>
      <span className="flex size-8 shrink-0 items-center justify-center bg-raised text-muted-foreground">
        <ApexMark className="size-4" />
      </span>
      <div className="min-w-0">
        <AnchoredTitle className="font-semibold">{title}</AnchoredTitle>
        {line ? <p className="mt-0.5 text-label text-muted-foreground">{line}</p> : null}
      </div>
    </div>
  )
}

function Field({ label, aside, children, as: Tag = "label" }: { label: string; aside?: ReactNode; children: ReactNode; as?: "label" | "div" }) {
  return (
    <Tag className="flex min-w-0 flex-col gap-1.5">
      <span className="flex items-baseline gap-2 text-label text-muted-foreground">
        {label}
        {aside ? <span className="ml-auto">{aside}</span> : null}
      </span>
      {children}
    </Tag>
  )
}

function Footer({ busy, ready, label, onSubmit }: { busy: boolean; ready: boolean; label: string; onSubmit: () => void }) {
  return (
    <div className="flex items-center gap-2 bg-shell/55 px-5 py-3">
      <Action className="ml-auto" onClick={closeApexDialog}>
        Cancel
      </Action>
      <Action tone="solid" data-apex-submit disabled={!ready || busy} onClick={onSubmit} className="gap-2">
        {busy ? "Making it…" : label}
        <Keys keys={formatChord("mod+enter")} inverted />
      </Action>
    </div>
  )
}

/** ⌘↩ anywhere in the form makes it. */
function submitKeys(submit: () => void) {
  return (event: KeyboardEvent) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      submit()
    }
  }
}

/**
 * Opens a conversation the host just started, once this window has heard of it, its composer ready for the first task.
 * `by` is the origin the person's Make Apex took as they pressed it: heard seconds later on a slow link, the Apex opens
 * as theirs only while they opened nothing since, and as the window's once they did, so an ask made meanwhile stands.
 */
async function openWhenHeard(by: Origin, conversation: string): Promise<void> {
  for (let tries = 0; tries < 40; tries += 1) {
    if (acpStore.get().conversations[conversation]) {
      acp.open(by, conversation)
      requestAnimationFrame(() => window.dispatchEvent(new CustomEvent("mako:focus-composer")))
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 125))
  }
}

/** A home folder itself is no project: an Apex there would let its Fins loose on everything the person keeps. */
const HOME = /^(?:\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)\/?$/

/** The Apex's folder: a chip, as the composer's, whose menu lists the projects you work in, newest first. */
function FolderPicker({ folders, folder, onChoose }: { folders: readonly { path: string; name: string }[]; folder: string; onChoose: (path: string) => void }) {
  const chosen = folders.find((each) => each.path === folder)
  return (
    <Menu modal={false}>
      <MenuTrigger asChild>
        <button
          type="button"
          data-apex-field="folder"
          aria-label={`Folder: ${chosen?.name ?? "none"}`}
          className="pressable flex h-7 max-w-full min-w-0 items-center gap-1.5 self-start bg-fill-hover px-2 text-ui font-medium text-foreground/85 hover:bg-fill-selected data-[state=open]:bg-fill-selected"
        >
          <FileIcon path={chosen?.path ?? "folder"} folder className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate">{chosen?.name ?? "Choose a folder"}</span>
          <ChevronDownIcon className="size-3 shrink-0 text-faint/70" />
        </button>
      </MenuTrigger>
      <MenuContent align="start" className="max-h-[min(20rem,var(--radix-dropdown-menu-content-available-height))] w-[22rem]">
        <MenuLabel>Its Fins work here, and stay here</MenuLabel>
        {folders.slice(0, 20).map((each) => (
          <MenuItem key={each.path} data-apex-folder={each.path} onSelect={() => onChoose(each.path)}>
            <FileIcon path={each.path} folder className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate">{each.name}</span>
              <span className="truncate text-label text-faint">{each.path.replace(/^\/Users\/[^/]+/, "~")}</span>
            </span>
            {each.path === folder ? <CheckIcon className="size-3.5 shrink-0" /> : null}
          </MenuItem>
        ))}
        {folders.length ? null : <p className="px-2 py-1.5 text-label text-faint">Open a project first: ⌘O.</p>}
      </MenuContent>
    </Menu>
  )
}

/**
 * `gathering`: Promote folder to Apex, a rail folder's Threads moved in as the new Apex's Fins once it's made (`gather`,
 * which says what stayed out), and the Apex standing where the folder stood.
 */
function NewApex({ folder: asked, cluster, suggestion, named, gathering }: { folder?: string; cluster?: { key: string; name: string }; suggestion?: string; named?: string; gathering?: { id: string; threads: readonly string[] } }) {
  useHarnessIdentity()
  const recent = useRecentProjects()
  // The project the window works in: a worktree's main checkout, never the worktree.
  const cwd = useSession((state) => state.meta?.cwd)
  const here = useWorktrees((state) => (cwd ? state.folderMap(cwd) ?? cwd : undefined))
  const composerHarness = useThreads((state) => state.composerHarness)
  const order = useHarnessOrder()
  // The project the window is in, never a Fin's worktree inside it.
  const project = here
  const folders = useMemo(() => {
    // Projects, never a Thread's own worktree of one: an Apex's folder is where its Fins' worktrees come from.
    const paths = [...new Set([asked, project, ...recent.map((each) => each.path)].filter((path): path is string => path !== undefined && path !== "" && !/\/\.mako\/worktrees\//.test(path) && !HOME.test(path)))]
    return paths.map((path) => ({ path, name: recent.find((each) => each.path === path)?.name ?? path.split("/").filter(Boolean).at(-1) ?? path }))
  }, [asked, project, recent])
  const sizing = useMemo(() => sizingLine(recent.map((each) => each.name)), [recent])
  const [name, setName] = useState(cluster?.name ?? named ?? "")
  const [description, setDescription] = useState("")
  const [folder, setFolder] = useState(asked ?? folders[0]?.path ?? "")
  const describeRef = useRef<HTMLTextAreaElement>(null)
  // Made from a cluster of unowned work: what it handles is drafted from those tasks, put in while the field is
  // still empty and selected so the person types over it. None without a utility model; the field stays empty.
  useEffect(() => {
    if (!cluster) return
    let current = true
    void draftForCluster(cluster.key).then((drafted) => {
      if (!current || !drafted) return
      setDescription((typed) => {
        if (typed) return typed
        requestAnimationFrame(() => describeRef.current?.select())
        return drafted
      })
    })
    return () => {
      current = false
    }
  }, [cluster])
  const profiles = useProviders((state) => state.profiles)
  const signedIn = useMemo(() => order.filter((each) => profiles[each]?.available), [order, profiles])
  const [target, setTarget] = useState<FinTarget | undefined>(undefined)
  const harness = target?.harness ?? signedIn[0] ?? composerHarness
  const [busy, setBusy] = useState(false)
  const nameRef = useRef<HTMLInputElement>(null)
  useEffect(() => nameRef.current?.focus(), [])
  const ready = Boolean(name.trim() && folder && harness && fitsAsDescription(description))
  const submit = async () => {
    if (!ready || busy) return
    const by = personNow()
    setBusy(true)
    const created = await createApex({
      name: name.trim(),
      ...(description.trim() && { description: description.trim() }),
      cwd: folder,
      harness,
      ...(target?.settings?.model && { model: target.settings.model }),
      ...(target?.settings?.options && Object.keys(target.settings.options).length && { options: target.settings.options }),
      clientKey: crypto.randomUUID(),
    })
    setBusy(false)
    if (!created) return
    // Its cluster or suggestion has an Apex now: the proposal goes.
    if (cluster) muteCluster(cluster.key)
    if (suggestion) quietApexSuggestion(suggestion)
    closeApexDialog()
    if (gathering) {
      promoteApexFolder(gathering.id, created.thread)
      void moveIntoApex({ thread: created.thread, name: name.trim() }, gathering.threads, confirmMoveIn)
    }
    void openWhenHeard(by, created.conversation)
  }
  return (
    <div className="flex min-h-0 flex-col" onKeyDown={submitKeys(() => void submit())}>
      <Heading title={gathering ? "Promote folder to Apex" : "New Apex"} line={gathering ? `${gatheredWords(gathering.threads.length)} ${sizing.line}` : sizing.line} />
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 pb-5">
        <Field label="Name">
          <input ref={nameRef} data-apex-field="name" className={cn(FIELD, "h-9 text-title")} placeholder={sizing.first} maxLength={APEX_NAME_CHARS} value={name} onChange={(event) => setName(event.target.value)} />
        </Field>
        <Field label={AREA_LABEL} aside={<DescriptionCount value={description} />}>
          <DescriptionField value={description} onChange={setDescription} textareaRef={describeRef} label={AREA_LABEL} />
        </Field>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Folder" as="div">
            <FolderPicker folders={folders} folder={folder} onChoose={setFolder} />
          </Field>
          <Field label="Starts on" as="div">
            <span data-apex-field="harness" className="flex">
              <TargetPicker
                forApex
                target={target ?? { harness }}
                profiles={profiles}
                signedIn={signedIn.length ? signedIn : order}
                asUsed="The model you last used there"
                onChoose={(next) => setTarget(next)}
              />
            </span>
          </Field>
        </div>
        <p data-apex-later className="text-label leading-snug text-faint">
          Its Fins can run on any of your devices.
          <br />
          Where it runs, and what it runs on, can change later.
        </p>
      </div>
      <Footer busy={busy} ready={ready} label="Make Apex" onSubmit={() => void submit()} />
    </div>
  )
}

function PromoteApex({ conversation, name: was, suggestion }: { conversation: string; name: string; suggestion?: string }) {
  const [name, setName] = useState(was)
  const [description, setDescription] = useState("")
  const [busy, setBusy] = useState(false)
  const nameRef = useRef<HTMLInputElement>(null)
  const describeRef = useRef<HTMLTextAreaElement>(null)
  useEffect(() => nameRef.current?.select(), [])
  // A draft of what it handles, from what the Thread has done: put in while the field is still empty, selected so the
  // person types over it. None when there's no utility model; the field stays as it was.
  useEffect(() => {
    let current = true
    void draftApexDescription(conversation).then((drafted) => {
      if (!current || !drafted) return
      setDescription((typed) => {
        if (typed) return typed
        requestAnimationFrame(() => {
          if (document.activeElement !== nameRef.current) describeRef.current?.select()
        })
        return drafted
      })
    })
    return () => {
      current = false
    }
  }, [conversation])
  const ready = Boolean(name.trim()) && fitsAsDescription(description)
  const submit = async () => {
    if (!ready || busy) return
    setBusy(true)
    const made = await promoteToApex(conversation, { name: name.trim(), ...(description.trim() && { description: description.trim() }) })
    setBusy(false)
    if (!made) return
    if (suggestion) quietApexSuggestion(suggestion)
    closeApexDialog()
  }
  return (
    <div className="flex min-h-0 flex-col" onKeyDown={submitKeys(() => void submit())}>
      <Heading title="Make this an Apex" line="It keeps its history, branch and Fins, and owns this area from now on." />
      <div className="flex flex-col gap-4 px-5 pb-5">
        <Field label="Name">
          <input ref={nameRef} data-apex-field="name" className={cn(FIELD, "h-9 text-title")} maxLength={APEX_NAME_CHARS} value={name} onChange={(event) => setName(event.target.value)} />
        </Field>
        <Field label={AREA_LABEL} aside={<DescriptionCount value={description} />}>
          <DescriptionField value={description} onChange={setDescription} textareaRef={describeRef} label={AREA_LABEL} placeholder={"Release trains, hotfixes and the changelog.\nCovers: the release branches, the changelog, store submissions.\nNot: feature work (the app's Apexes)."} />
        </Field>
      </div>
      <Footer busy={busy} ready={ready} label="Make Apex" onSubmit={() => void submit()} />
    </div>
  )
}

/** Whether a description as typed fits its room: its line and what's below it each within theirs. */
function fitsAsDescription(value: string): boolean {
  return descriptionRefusal(value) === undefined
}
