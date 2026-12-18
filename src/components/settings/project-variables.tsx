import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react"
import type { ProjectVariableRow, ProjectVariablesView, VariableScope } from "@mako/host/contracts/project-variables"
import { VARIABLE_VALUE_MAX, variableNameProblem, variableValueProblem } from "@mako/host/contracts/project-variables"
import { KeyRoundIcon, PlusIcon } from "lucide-react"
import { Action, Chip, Eyebrow, Field, ListCard, ListCardRow, Segmented, Select, Toggle } from "@/components/ui/kit"
import { Shimmer } from "@/components/ui/shimmer"
import { cn } from "@/lib/utils"
import { cloudAccount } from "@/state/cloud-account"
import {
  deleteQuestion,
  projectThreads,
  readProjectVariables,
  removeProjectVariable,
  setProjectVariablesHere,
  typedVariableName,
  useProjectVariables,
  writeProjectVariable,
} from "@/state/project-variables"
import { useThreadTitle } from "@/state/thread-titles"
import { localWords } from "@mako/protocol/computer-words"

const SCOPE_WORDS = { project: "This project", personal: "Just me, every project", thread: "One Thread" } satisfies Record<VariableScope, string>
const SCOPE_CHIPS = { project: "Project", personal: "Personal", thread: "Thread" } satisfies Record<VariableScope, string>
/** How long the quiet word after a change stays. */
const SAID_MS = 8_000

/**
 * A project's environment variables, in Settings › Projects & Git › Environment: a table of names, each with its scope and
 * when it was last written, and Add, Replace and Delete. A value is typed once and never shown again: replacing one
 * writes a new value without reading the old.
 */
export function VariablesPart({ root }: { root: string }) {
  const session = useProjectVariables((state) => state.session)
  const repository = useProjectVariables((state) => state.byFolder[root]?.repository)
  useEffect(() => {
    void readProjectVariables(root)
    const again = () => { if (document.visibilityState === "visible") void readProjectVariables(root) }
    window.addEventListener("focus", again)
    return () => window.removeEventListener("focus", again)
  }, [root, session])
  return <Environment key={JSON.stringify([session, root, repository])} root={root} />
}

function Environment({ root }: { root: string }) {
  const view = useProjectVariables((state) => state.byFolder[root])
  const failed = useProjectVariables((state) => state.failed[root])
  const busy = useProjectVariables((state) => state.busy[root])
  const said = useProjectVariables((state) => state.said[root])
  const [adding, setAdding] = useState(false)

  const problem = failed ?? view?.problem
  if (!view || problem) {
    return (
      <Part title="Variables">
        <Row>
          {problem ? (
            <div className="flex items-center gap-3">
              <p className="min-w-0 flex-1 text-label text-caution">{problem}</p>
              <Action tone="tonal" onClick={() => void readProjectVariables(root)}>Check again</Action>
            </div>
          ) : <p className="text-label text-faint"><Shimmer text="Reading the account…" /></p>}
        </Row>
      </Part>
    )
  }
  // Older hosts can report no-cloud when they cannot manage variables.
  if (view.state === "no-cloud" || view.state === "unavailable") return null
  if (view.state === "no-repository") {
    return (
      <Part title="Variables">
        <Row><p className="text-label leading-relaxed text-faint">Open a GitHub repository to manage variables. Threads in this folder receive no account variables.</p></Row>
      </Part>
    )
  }
  if (view.state === "signed-out") {
    return (
      <Part title="Variables">
        <Row>
          <div className="flex items-center gap-3">
            <p className="min-w-0 flex-1 text-label leading-relaxed text-muted-foreground">Your account keeps a project&apos;s secrets and settings, encrypted, and gives them to its Threads wherever they run.</p>
            <Action tone="tonal" onClick={() => void cloudAccount.signIn()}>Sign in</Action>
          </div>
        </Row>
      </Part>
    )
  }
  return (
    <Part
      title="Variables"
      hint="New processes receive variables on enabled computers. Values are never shown again."
      action={!adding ? (
        <Action size="xs" className="text-muted-foreground" data-variables-action="add" onClick={() => setAdding(true)}>
          <PlusIcon />
          Add
        </Action>
      ) : null}
    >
      {adding ? <AddRow root={root} view={view} onDone={() => setAdding(false)} /> : null}
      {view.variables.length ? (
        view.variables.map((row) => <VariableRow key={`${row.scope}:${row.thread ?? ""}:${row.name}`} root={root} row={row} target={view.target} busy={busy} />)
      ) : !adding ? (
        <Row>
          <p className="text-label leading-relaxed text-faint">
            None yet. Add an API key or a setting, and every Thread of {view.project.split("/").at(-1)} gets it in its environment, on a cloud machine and{localWords(view.here ? " on this Mac" : " on this Mac once it’s on below")}.
          </p>
        </Row>
      ) : null}
      {view.state === "ready" ? <HereRow root={root} view={view} busy={busy} /> : null}
      <Quiet said={said} />
    </Part>
  )
}

/** Show who received the last change until the message fades. */
function Quiet({ said }: { said?: { words: string; at: number } }) {
  // The word stays while it's fresh: shown when it arrives, let go once it's old.
  const [gone, setGone] = useState<number | undefined>(undefined)
  useEffect(() => {
    if (!said) return
    const timer = setTimeout(() => setGone(said.at), Math.max(0, SAID_MS - (Date.now() - said.at)))
    return () => clearTimeout(timer)
  }, [said])
  const fresh = said !== undefined && gone !== said.at
  if (!fresh) return null
  return (
    <div className="px-4 pb-3 pt-1" aria-live="polite">
      <p className="text-label text-faint [animation:mako-loading-in_200ms_ease]" data-variables-said>{said.words}</p>
    </div>
  )
}

function VariableRow({ root, row, busy, target }: { root: string; target: ProjectVariablesView["target"]; row: ProjectVariableRow; busy: string | undefined }) {
  const [mode, setMode] = useState<"view" | "replace" | "delete">("view")
  const title = useThreadTitle(row.thread)
  const key = `${row.scope}:${row.name}`
  const working = busy === `write:${key}` || busy === `remove:${key}`
  const where = row.scope === "thread" ? title ?? "a Thread" : undefined
  return (
    <ListCardRow className={cn("py-2.5", row.overridden && "opacity-60")} data-variable={row.name} data-variable-scope={row.scope}>
      <div className="flex items-center gap-3">
        <code className="w-52 shrink-0 truncate font-mono text-label text-foreground" title={row.name}>{row.name}</code>
        <span className="flex min-w-0 flex-1 items-center gap-2">
          <Chip>{SCOPE_CHIPS[row.scope]}</Chip>
          {where ? <span className="min-w-0 truncate text-label text-muted-foreground">{where}</span> : null}
          {row.overridden ? <span className="truncate text-label text-faint">The project’s wins here</span> : null}
        </span>
        <span className="shrink-0 text-label text-faint tabular-nums" title={new Date(row.updatedAt).toLocaleString()}>
          {updated(row)}
        </span>
        {mode === "view" ? (
          <span className="flex shrink-0 items-center gap-0.5">
            <Action size="xs" className="text-muted-foreground" data-variable-action="replace" disabled={busy !== undefined} onClick={() => setMode("replace")}>Replace</Action>
            <Action size="xs" className="text-muted-foreground" data-variable-action="delete" disabled={busy !== undefined} onClick={() => setMode("delete")}>Delete</Action>
          </span>
        ) : null}
      </div>
      {mode === "replace" ? (
        <ValueForm
          label={`New value for ${row.name}`}
          busy={working}
          submit="Replace"
          onCancel={() => setMode("view")}
          onSubmit={async (value) => {
            if (await writeProjectVariable(root, { name: row.name, scope: row.scope, value, thread: row.thread }, target)) setMode("view")
          }}
        />
      ) : null}
      {mode === "delete" ? (
        <div className="mt-2 flex items-center gap-3">
          <p className="min-w-0 flex-1 text-label text-muted-foreground">{deleteQuestion(row)}</p>
          <Action size="xs" className="text-muted-foreground" onClick={() => setMode("view")}>Keep</Action>
          <Action
            size="xs"
            tone="tonal"
            className="text-negative"
            data-variable-action="delete-confirm"
            disabled={working}
            onClick={() => void removeProjectVariable(root, { name: row.name, scope: row.scope, thread: row.thread }, target).then((done) => done && setMode("view"))}
          >
            {working ? "Deleting…" : "Delete"}
          </Action>
        </div>
      ) : null}
    </ListCardRow>
  )
}

/** A value typed once: hidden as it's typed, sent, and cleared. Nothing reads it back. */
function ValueForm({ label, submit, busy, onSubmit, onCancel }: { label: string; submit: string; busy: boolean; onSubmit: (value: string) => Promise<void>; onCancel: () => void }) {
  const [value, setValue] = useState("")
  const problem = value ? variableValueProblem(value) : undefined
  const send = (event: FormEvent) => {
    event.preventDefault()
    if (!value || problem || busy) return
    const typed = value
    setValue("")
    void onSubmit(typed)
  }
  return (
    <form className="mt-2 flex items-center gap-2" onSubmit={send}>
      <KeyRoundIcon className="size-3.5 shrink-0 text-faint" />
      <Field
        type="password"
        autoFocus
        autoComplete="off"
        spellCheck={false}
        maxLength={VARIABLE_VALUE_MAX}
        aria-label={label}
        placeholder="Value"
        className="min-w-0 flex-1 font-mono"
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Escape") onCancel() }}
      />
      <Action size="sm" className="text-muted-foreground" onClick={onCancel}>Cancel</Action>
      <Action size="sm" tone="solid" type="submit" disabled={!value || problem !== undefined || busy}>{busy ? "Saving…" : submit}</Action>
      {problem ? <span className="sr-only">{problem}</span> : null}
    </form>
  )
}

function AddRow({ root, view, onDone }: { root: string; view: ProjectVariablesView; onDone: () => void }) {
  const [name, setName] = useState("")
  const [value, setValue] = useState("")
  const [scope, setScope] = useState<VariableScope>(view.repository ? "project" : "personal")
  const threads = useMemo(() => projectThreads(root), [root])
  const [thread, setThread] = useState(threads[0]?.id ?? "")
  const [busy, setBusy] = useState(false)
  const nameRef = useRef<HTMLInputElement>(null)
  const nameProblem = name ? variableNameProblem(name) : undefined
  const valueProblem = value ? variableValueProblem(value) : undefined
  const taken = view.variables.some((row) => row.name === name && row.scope === scope && (scope !== "thread" || row.thread === thread))
  const scopes: Array<{ value: VariableScope; label: string }> = [
    ...(view.repository ? [{ value: "project" as const, label: SCOPE_WORDS.project }] : []),
    { value: "personal", label: SCOPE_WORDS.personal },
    ...(threads.length ? [{ value: "thread" as const, label: SCOPE_WORDS.thread }] : []),
  ]
  const ready = name && value && !nameProblem && !valueProblem && (scope !== "thread" || thread)
  const send = async (event: FormEvent) => {
    event.preventDefault()
    if (!ready || busy) return
    setBusy(true)
    const typed = value
    setValue("")
    const done = await writeProjectVariable(root, { name, scope, value: typed, thread: scope === "thread" ? thread : undefined }, view.target)
    setBusy(false)
    if (done) onDone()
    else nameRef.current?.focus()
  }
  return (
    <ListCardRow className="py-3">
      <form className="flex flex-col gap-2.5" onSubmit={(event) => void send(event)} data-variables-form>
        <div className="flex items-center gap-2">
          <Field
            ref={nameRef}
            autoFocus
            autoComplete="off"
            spellCheck={false}
            maxLength={64}
            aria-label="Name"
            placeholder="NAME"
            className="w-52 shrink-0 font-mono"
            value={name}
            onChange={(event) => setName(typedVariableName(event.target.value))}
            onKeyDown={(event) => { if (event.key === "Escape") onDone() }}
          />
          <KeyRoundIcon className="size-3.5 shrink-0 text-faint" />
          <Field
            type="password"
            autoComplete="off"
            spellCheck={false}
            maxLength={VARIABLE_VALUE_MAX}
            aria-label="Value"
            placeholder="Value"
            className="min-w-0 flex-1 font-mono"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Escape") onDone() }}
          />
        </div>
        <div className="flex items-center gap-2">
          <Segmented value={scope} options={scopes} onChange={setScope} label="Who gets it" />
          {scope === "thread" ? (
            <Select aria-label="Which Thread" value={thread} onChange={(event) => setThread(event.target.value)} className="h-6 max-w-[14rem] text-label">
              {threads.map((each) => <option key={each.id} value={each.id}>{each.title}</option>)}
            </Select>
          ) : null}
          <span className="min-w-0 flex-1 truncate text-label text-faint">
            {nameProblem ?? valueProblem ?? (taken ? `Replaces the ${SCOPE_CHIPS[scope].toLowerCase()} ${name}.` : scope === "personal" ? "Follows you to every project; a project’s own of the same name wins." : scope === "thread" ? "Only that Thread, over the project’s." : "")}
          </span>
          <Action size="sm" className="text-muted-foreground" onClick={onDone}>Cancel</Action>
          <Action size="sm" tone="solid" type="submit" disabled={!ready || busy} data-variables-action="save">{busy ? "Saving…" : "Save"}</Action>
        </div>
      </form>
    </ListCardRow>
  )
}

/** This Mac's own Threads of the project, given the project's and the person's variables too, or not. */
function HereRow({ root, view, busy }: { root: string; view: ProjectVariablesView; busy: string | undefined }) {
  return (
    <ListCardRow className="py-2.5">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-ui font-medium text-foreground">{localWords("Use on this Mac")}</p>
          <p className="mt-0.5 text-label leading-relaxed text-muted-foreground">
            {localWords("This Mac’s Threads of the project get them too, held in memory while each runs. Cloud Threads always do.")}
          </p>
        </div>
        <Toggle label={localWords("Use on this Mac")} on={view.here} disabled={busy !== undefined} onChange={() => void setProjectVariablesHere(root, !view.here, view.target)} />
      </div>
    </ListCardRow>
  )
}

function updated(row: ProjectVariableRow): string {
  const by = row.updatedBy.kind === "web" ? "on the web" : row.updatedBy.name ? `on ${row.updatedBy.name}` : undefined
  return [ago(row.updatedAt), by].filter(Boolean).join(" · ")
}

function ago(at: number): string {
  const minutes = Math.round((Date.now() - at) / 60_000)
  if (minutes < 1) return "Just now"
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} h ago`
  const days = Math.round(hours / 24)
  return days < 30 ? `${days} d ago` : new Date(at).toLocaleDateString()
}

function Part({ title, hint, action, children }: { title: string; hint?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2" data-project-part={title}>
      <div className="flex items-baseline gap-3">
        <Eyebrow>{title}</Eyebrow>
        {hint ? <span className="min-w-0 flex-1 truncate text-label text-faint">{hint}</span> : <span className="flex-1" />}
        {action}
      </div>
      <ListCard>{children}</ListCard>
    </section>
  )
}

function Row({ children }: { children: ReactNode }) {
  return <ListCardRow className="py-3">{children}</ListCardRow>
}
