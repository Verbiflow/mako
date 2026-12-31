import { useState, useSyncExternalStore } from "react"
import { FileIcon, FilmIcon, RotateCwIcon, XIcon } from "lucide-react"
import { useExit } from "@/components/ui/exit-motion"
import { failedWhy, filesWords, pausesWords, share, tileLabel, tileWords } from "./file-words"
import { retryFile, useHeldFiles, type HeldFile } from "./held-files"
import { retryHeld, takeBack, useHeldMessages, dropHeldFile, type HeldMessage } from "./held-messages"

/**
 * An attached file's tile: a photo, a video's frame or its name, with its size, and while it's on its way how much of
 * it is there. One that failed is tried again by a tap; any can be taken out. Taken out, it shrinks away and the rest
 * close up (`exit-motion.ts`).
 */
export function FileTile({ file, onRemove, onOpen }: { file: HeldFile; onRemove: () => void; onOpen?: () => void }) {
  const exit = useExit<HTMLLIElement>(`attachment:${file.id}`, { motion: "shrink" })
  const { standing } = file
  const video = file.mimeType.startsWith("video/")
  // A picture this browser can't draw (a HEIC photo outside Safari) shows its name, as any other file does.
  const [undrawable, setUndrawable] = useState<string>()
  const picture = file.picture === undrawable ? undefined : file.picture
  const drawn = picture ? (
    <img src={picture} alt="" className="size-full object-cover" onError={() => setUndrawable(picture)} />
  ) : (
    <span className="web-file-name flex size-full flex-col items-center gap-1 px-1.5 pt-3 text-center">
      {video ? <FilmIcon className="size-4 text-muted-foreground" /> : <FileIcon className="size-4 text-muted-foreground" />}
      <span className="w-full truncate text-label text-muted-foreground">{file.name}</span>
    </span>
  )
  const moving = standing.kind === "sending" || standing.kind === "preparing"
  return (
    <li ref={exit} className="web-attachment" data-file={file.name} data-standing={standing.kind} aria-label={tileLabel(file)}>
      {standing.kind === "failed" && standing.again ? (
        <button type="button" aria-label={`Try ${file.name} again`} className="size-full" onClick={() => retryFile(file.id)}>
          {drawn}
          <span className="web-attachment-again">
            <RotateCwIcon className="size-4" />
          </span>
        </button>
      ) : onOpen && picture && !video ? (
        <button type="button" aria-label={`Draw on ${file.name}`} className="size-full" onClick={onOpen}>
          {drawn}
        </button>
      ) : (
        drawn
      )}
      <span aria-hidden className="web-attachment-words" data-over-picture={picture ? "" : undefined}>
        {tileWords(file)}
      </span>
      {moving ? (
        <span aria-hidden className="web-attachment-bar" data-preparing={standing.kind === "preparing" || undefined}>
          <span style={{ transform: `scaleX(${share(file)})` }} />
        </span>
      ) : null}
      <button type="button" aria-label={`Remove ${file.name}`} className="web-attachment-remove" onClick={onRemove}>
        <XIcon className="size-3" strokeWidth={2.5} />
      </button>
    </li>
  )
}

function useOnline(): boolean {
  return useSyncExternalStore(
    (changed) => {
      window.addEventListener("online", changed)
      window.addEventListener("offline", changed)
      return () => {
        window.removeEventListener("online", changed)
        window.removeEventListener("offline", changed)
      }
    },
    () => navigator.onLine,
    () => true
  )
}

/** The files of one message on their way, with where they stand in words. */
export function FilesGoing({ ids, to, onRemove }: { ids: readonly string[]; to: string; onRemove: (id: string) => void }) {
  const all = useHeldFiles((state) => state.files)
  const online = useOnline()
  const files = ids.flatMap((id) => all.get(id) ?? [])
  const failed = failedWhy(files)
  const pauses = failed ? undefined : pausesWords(files)
  return (
    <div className="min-w-0 flex-1">
      <ul role="list" aria-label="Its files" className="web-scroll web-attachments flex gap-2 overflow-x-auto">
        {files.map((file) => (
          <FileTile key={file.id} file={file} onRemove={() => onRemove(file.id)} />
        ))}
      </ul>
      <p role="status" className={failed ? "text-label text-negative" : "text-label text-muted-foreground"} data-files-words>
        {failed ?? filesWords(files, to, online)}
      </p>
      {pauses ? <p className="text-label text-faint">{pauses}</p> : null}
    </div>
  )
}

const NONE: readonly HeldMessage[] = []

/** Over the composer, the messages of this conversation whose files are still on their way, each to take back. */
export function HeldMessages({ conversation, draftKey }: { conversation: string; draftKey: string }) {
  const messages = useHeldMessages((state) => (state.messages.some((each) => each.conversation === conversation) ? state.messages : NONE))
  const here = messages.filter((each) => each.conversation === conversation)
  if (!here.length) return null
  return (
    <ul role="list" aria-label="Messages on their way" className="mx-auto flex w-full max-w-content flex-col gap-1.5 px-3 pb-1">
      {here.map((message) => (
        <HeldRow key={message.id} message={message} draftKey={draftKey} />
      ))}
    </ul>
  )
}

function HeldRow({ message, draftKey }: { message: HeldMessage; draftKey: string }) {
  const refused = useHeldMessages((state) => state.refused.get(message.id))
  return (
    <li className="web-held" data-held-message={refused ? "refused" : "going"}>
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 truncate text-ui">{message.text || "Files"}</p>
        {refused ? (
          <button type="button" className="web-quiet-button web-unsent-action" onClick={() => retryHeld(message.id)}>
            Retry
          </button>
        ) : null}
        <button type="button" aria-label="Take this message back" className="web-icon-button size-9" onClick={() => takeBack(message.id, draftKey)}>
          <XIcon className="size-4" />
        </button>
      </div>
      {refused ? (
        <p role="alert" className="pr-3 pb-1.5 text-label text-negative">
          {refused}
        </p>
      ) : (
        <FilesGoing ids={message.files} to={message.name} onRemove={(file) => dropHeldFile(message.id, file)} />
      )}
    </li>
  )
}
