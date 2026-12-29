import { useState } from "react"
import { OutputShare } from "@/components/share/output-share"
import { Action } from "@/components/ui/kit"
import { OUTPUT_PREVIEW_BYTES, outputSource, type FileVersion } from "@/lib/automation-outputs"
import { downloadOutput, readOutput } from "@/state/automation-outputs"
import { Changes } from "./run-result"

type Preview = { kind: "source"; text: string; before?: string } | { kind: "note"; text: string }

function OutputFile({ output, previous }: FileVersion) {
  const [preview, setPreview] = useState<Preview>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const { name, file, state, revision, why } = output
  async function act(action: "open" | "compare" | "download") {
    setBusy(true)
    setFailed(false)
    try {
      if (action === "download") return await downloadOutput(output)
      const compare = action === "compare" ? previous : undefined
      if (compare && output.sha256 && output.sha256 === compare.sha256) {
        setPreview({ kind: "note", text: "Identical files" })
        return
      }
      const large = (output.bytes ?? 0) > OUTPUT_PREVIEW_BYTES || (compare?.bytes ?? 0) > OUTPUT_PREVIEW_BYTES
      const text = large ? undefined : outputSource(await readOutput(output))
      const before = compare && text !== undefined ? outputSource(await readOutput(compare)) : undefined
      if (text !== undefined && (!compare || before !== undefined)) setPreview({ kind: "source", text, before })
      else {
        const sizes = compare?.bytes && output.bytes ? `v${compare.revision} · ${compare.bytes.toLocaleString()} bytes → v${revision} · ${output.bytes.toLocaleString()} bytes. ` : ""
        setPreview({ kind: "note", text: sizes + "Download to inspect the file. Preview supports small text files." })
      }
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div data-output-file={revision} className="flex min-w-0 flex-col gap-1 py-1 text-label [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-medium text-foreground">{name}{revision && " · v" + revision}</span>
        <span className="text-muted-foreground">{file}</span>
        {state === "kept" && revision ? (
          <>
            <Action tone="quiet" size="xs" disabled={busy} data-open-output onClick={() => void act("open")}>Open</Action>
            {previous && <Action tone="quiet" size="xs" disabled={busy} data-compare-output onClick={() => void act("compare")}>Compare with v{previous.revision}</Action>}
            <Action tone="quiet" size="xs" disabled={busy} data-download-output onClick={() => void act("download")}>Download</Action>
            <OutputShare output={output} />
          </>
        ) : <span className="text-caution">{state === "pending" ? "Saving to account" : why ?? "Not saved"}</span>}
      </div>
      {busy && <span role="status">Reading file…</span>}
      {failed && <span role="alert" className="text-caution">Couldn’t read this version. Try again when connected to the account that saved it.</span>}
      {preview && (
        <div data-output-preview className="bg-raised p-2">
          <div className="flex items-center justify-between text-faint">
            <span>Account file · v{revision}</span>
            <Action tone="quiet" size="xs" onClick={() => setPreview(undefined)}>Close</Action>
          </div>
          <div className="max-h-72 overflow-auto leading-relaxed select-text">
            {preview.kind === "note" ? preview.text : preview.before !== undefined ? (
              <Changes before={preview.before} text={preview.text} label={"v" + previous?.revision} />
            ) : <pre className="whitespace-pre-wrap">{preview.text}</pre>}
          </div>
        </div>
      )}
    </div>
  )
}

export function OutputFiles({ files }: { files?: FileVersion[] }) {
  return files?.map(({ output, previous }) => (
    <OutputFile key={JSON.stringify([output.series, output.name, output.occurrence, output.revision, output.sha256, previous?.revision])} output={output} previous={previous} />
  ))
}
