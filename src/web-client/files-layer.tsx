import { useCallback, useEffect } from "react"
import { filesScreenChunk } from "./chunks"
import { CodeLoading, CodeUnavailable } from "./code-unavailable"
import { closeFiles, followFilesHistory, leftFiles, useFilesOpen } from "./files-open"
import { leftReview, reviewOpenStore } from "./review-open"
import type { WebForm } from "./route"
import { useSideLayer } from "./side-layer"

/**
 * Files on the web: a conversation's folder, browsed and searched on the computer that runs it, where Changes goes
 * (over the Thread on a phone, beside the transcript on a laptop), and a file read there with its source highlighted.
 * The two take turns: opening one puts the other away.
 */
export function FilesLayer({ form, place }: { form: WebForm; place: string | undefined }) {
  const open = useFilesOpen((state) => state.open)
  useEffect(() => followFilesHistory(), [])
  useEffect(() => reviewOpenStore.subscribe(() => {
    if (reviewOpenStore.get().open) leftFiles()
  }), [])
  useEffect(() => {
    if (open) leftReview()
  }, [open])
  const { layer, shown } = useSideLayer(open, form, place, leftFiles)

  const screen = filesScreenChunk.use()
  const failed = filesScreenChunk.useFailed()
  const slow = filesScreenChunk.useSlow()
  const retry = useCallback(() => filesScreenChunk.read().then(() => undefined), [])
  useEffect(() => {
    if (open) void filesScreenChunk.read().catch(() => undefined)
  }, [open])

  if (!shown) return null
  return (
    <div ref={layer} className={form === "desk" ? "rv-layer animate-switch" : "rv-layer"} data-form={form} data-closing={open ? undefined : ""}>
      {screen ? <screen.FilesScreen key={shown.conversation} open={shown} touch={form !== "desk"} /> : failed ? <CodeUnavailable what="Files" retry={retry} onClose={closeFiles} /> : <CodeLoading what="Files" slow={slow} />}
    </div>
  )
}
