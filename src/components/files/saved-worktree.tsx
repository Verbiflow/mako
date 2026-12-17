import { useEffect, useState, type ReactNode } from "react"
import { ArrowLeftIcon, FileTextIcon, GitBranchIcon } from "lucide-react"
import type { SavedWorktreeCatalog, SavedWorktreeRequest } from "@mako/host/contracts/synced-project"
import { Action } from "@/components/ui/kit"
import { savedWorktreeReader, useSavedWorktreePolicy } from "@/state/saved-worktree"
import { useTranscriptOwner } from "@/state/transcript-owner"

type Panel = { id: string; panel: "files" | "changes"; device: string; fallback: ReactNode }
type Reader = NonNullable<ReturnType<typeof savedWorktreeReader>>
type Selection = NonNullable<SavedWorktreeRequest["file"]>
type Member = SavedWorktreeCatalog["members"][number]

export function SavedWorktree(props: Panel) {
  const { generation } = useTranscriptOwner(props.id)
  const version = useSavedWorktreePolicy(state => state.version)
  return <SavedPanel key={generation + "/" + version} {...props} generation={generation} version={version} />
}

function SavedPanel({ id, panel, device, fallback, generation, version }: Panel & { generation: number; version: number }) {
  const [reader] = useState(() => savedWorktreeReader(id, generation, version))
  const [catalog, setCatalog] = useState<SavedWorktreeCatalog | null>()
  useEffect(() => {
    if (!reader) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = async () => {
      if (stopped) return
      const result = await reader.read()
      if (stopped) return
      if (result?.kind !== "catalog" || result.expires <= Date.now()) return setCatalog(null)
      setCatalog(result)
      timer = setTimeout(() => setCatalog(null), result.expires - Date.now())
    }
    queueMicrotask(() => void load())
    return () => { stopped = true; clearTimeout(timer) }
  }, [reader])
  if (!reader || catalog === null) return fallback
  if (!catalog) return <div className="p-3 text-ui text-muted-foreground">Checking saved files…</div>
  return (
    <div data-device-off="saved" className="flex h-full min-h-0 flex-col text-ui">
      <div className="shrink-0 border-b border-hairline px-3 py-2">
        <div className="flex items-center gap-1.5 font-medium"><GitBranchIcon className="size-3.5 shrink-0" /><span className="truncate">{reader.branch}</span></div>
        <p className="text-label text-muted-foreground">{device} is offline · Saved worktree · Read only</p>
      </div>
      <SavedFiles key={panel} reader={reader} catalog={catalog} changes={panel === "changes"} />
    </div>
  )
}

function status(file: Member["files"][number]) {
  return [file.staged && "Staged", file.unstaged && "Unstaged", file.untracked && "Untracked", file.deleted && "Deleted"].filter(Boolean).join(" · ")
}

function SavedFiles({ reader, catalog, changes }: { reader: Reader; catalog: SavedWorktreeCatalog; changes: boolean }) {
  const [selection, select] = useState<Selection>()
  if (selection) {
    const member = catalog.members.find(repo => repo.slot === selection.slot)
    const file = member?.files.find(item => item.path === selection.path)
    const versions = !!file && (file.staged || file.unstaged || file.untracked)
    return <SavedText reader={reader} file={selection} versions={versions} back={() => select(undefined)} />
  }
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      {catalog.members.map(member => {
        const files = changes ? member.files.filter(file => file.staged || file.unstaged || file.untracked) : member.files
        const open = (path: string) => select({ path, slot: member.slot, layer: "work", revision: catalog.revision })
        return (
          <section key={member.slot} className="border-b border-hairline px-2 py-3">
            <div className="px-1 pb-2 text-label text-muted-foreground">
              {member.slot && <h3 className="truncate text-ui font-medium text-foreground">{member.slot}</h3>}
              <p>HEAD <code>{member.head.slice(0, 9)}</code>{member.base && <> · Git base <code>{member.base.slice(0, 9)}</code></>}</p>
              {!!member.withheld && <p>{member.withheld} {member.withheld === 1 ? "path" : "paths"} omitted from this copy.</p>}
              {member.base && !changes && <>
                <p className="mt-2">Only saved differences are listed. Open an unchanged file by its path in this repository.</p>
                <form className="mt-2 flex gap-1" onSubmit={event => {
                  event.preventDefault()
                  const path = event.currentTarget.querySelector("input")?.value
                  if (path) open(path)
                }}>
                  <input required name="path" aria-label="Repository file path" maxLength={1024} placeholder="src/example.ts" autoComplete="off" spellCheck={false}
                    className="min-w-0 flex-1 bg-raised px-2 text-ui text-foreground" />
                  <Action type="submit" tone="tonal">Open</Action>
                </form>
              </>}
            </div>
            {!files.length && <p className="px-1 text-muted-foreground">{changes ? "No saved changes to show." : "No saved paths to list."}</p>}
            {files.map(file => (
              <button type="button" key={file.path} className="pressable flex w-full items-center gap-2 px-1 py-1.5 text-left hover:bg-fill-hover" onClick={() => open(file.path)}>
                <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="min-w-0">
                  <span className="block break-all">{file.path}</span>
                  <span className="block text-label text-muted-foreground">{status(file) || (member.base ? "Committed" : "Unchanged")}</span>
                </span>
              </button>
            ))}
          </section>
        )
      })}
    </div>
  )
}

const layers = [["head", "HEAD"], ["index", "Index"], ["work", "Working tree"]] as const

function SavedText({ reader, file, versions, back }: { reader: Reader; file: Selection; versions: boolean; back: () => void }) {
  const [layer, setLayer] = useState(file.layer)
  return <>
    <div className="shrink-0 border-b border-hairline p-2">
      <Action onClick={back}><ArrowLeftIcon />Back</Action>
      <h3 className="break-all px-2 py-1 font-medium">{file.slot && file.slot + "/"}{file.path}</h3>
      {versions && <div className="flex flex-wrap gap-1">
        {layers.map(([key, label]) => <Action key={key} aria-pressed={key === layer} data-on={key === layer} onClick={() => setLayer(key)}>{label}</Action>)}
      </div>}
    </div>
    <LayerText key={layer} reader={reader} file={file} layer={layer} />
  </>
}

function LayerText({ reader, file, layer }: { reader: Reader; file: Selection; layer: Selection["layer"] }) {
  const [result, setResult] = useState<Awaited<ReturnType<Reader["read"]>>>()
  useEffect(() => {
    let stopped = false
    queueMicrotask(() => {
      if (!stopped) void reader.read({ ...file, layer }).then(value => { if (!stopped) setResult(value) })
    })
    return () => { stopped = true }
  }, [reader, file, layer])
  if (result === undefined) return <p className="p-3 text-muted-foreground">Reading saved text…</p>
  if (result?.kind !== "file") return <p className="p-3 text-muted-foreground">Unavailable in this copy. Check the path or reopen the Thread when its computer reconnects.</p>
  return <>
    <p className="px-3 py-2 text-label text-muted-foreground">{result.from === "base" ? "Verified Git base" : "Saved snapshot"}{result.mode && " · " + result.mode}</p>
    {result.text ? <pre className="min-h-0 flex-1 select-text overflow-auto px-3 pb-3 font-mono text-code">{result.text}</pre>
      : <p className="px-3 text-muted-foreground">{result.text === null ? "No file in this version." : "Empty file"}</p>}
  </>
}
