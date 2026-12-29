import { useState } from "react"
import { formatBytes } from "@/lib/attachments"
import { pageBundle } from "@/state/turn-media"

type Result = Awaited<ReturnType<typeof pageBundle>>
const messages = {
  saved: "Saved with the run’s artifacts as a downloadable ZIP.",
  off: "This run needs an account connection and artifact storage to save a ZIP.",
  full: "Free space in artifact storage before saving this page.",
  unavailable: "Ask the agent to show the page again to capture a fresh copy.",
  unknown: "Check the run’s artifacts before trying again. The save may have finished.",
}

export function PageBundle({ conversation, version, name }: { conversation: string; version: string; name: string }) {
  const [result, setResult] = useState<Result>()
  const [busy, setBusy] = useState(false)
  async function request(action: "review" | "save") {
    setBusy(true)
    setResult(await pageBundle(conversation, version, action))
    setBusy(false)
  }
  const button = "pressable h-7 px-2 hover:bg-fill-hover hover:text-foreground disabled:opacity-50"
  return (
    <div className="min-w-0 text-label text-muted-foreground" aria-live="polite">
      {result?.kind === "review" ? (
        <div className="flex flex-col gap-2 bg-fill-hover p-3">
          <strong className="text-foreground">Save {result.files.length} {result.files.length === 1 ? "file" : "files"} with this run? · {formatBytes(result.bytes)}</strong>
          <p>Anyone with access to this run or its parent run can download these files individually or as a ZIP. This includes current and future Thread shares.</p>
          <ul className="max-h-40 overflow-auto font-mono text-foreground">
            {result.files.map((file) => <li key={file} className="whitespace-pre-wrap break-all"><bdi>{file}</bdi></li>)}
          </ul>
          <div className="flex gap-2">
            <button type="button" className={button + " bg-fill-selected font-medium text-foreground"} disabled={busy} onClick={() => void request("save")}>{busy ? "Saving…" : "Save with run"}</button>
            <button type="button" className={button} disabled={busy} onClick={() => setResult(undefined)}>Cancel</button>
          </div>
        </div>
      ) : (
        <>
          {result && <span>{messages[result.kind]}</span>}
          {result?.kind !== "saved" && <button type="button" className={button + " max-w-full truncate align-middle"} disabled={busy} onClick={() => void request("review")}>{busy ? "Checking files…" : "Review files for ZIP · " + name}</button>}
        </>
      )}
    </div>
  )
}
