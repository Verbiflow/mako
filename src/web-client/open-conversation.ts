import { useEffect, useState } from "react"
import { useWebClient } from "./client"
import type { WebSession } from "./threads"

/**
 * Opens a Session's conversation on its owner while `open` holds: its turns read when this page holds none, then its
 * batches. The Thread's screen calls it as it mounts (`ThreadBody`), beside the transcript's code (`transcriptChunk`),
 * not the transcript once its code is here. Opened that way, a cold open's read waited for the code to arrive: an
 * Apex opened from the phone's list asked its owner 42 frames after the tap on a loaded runner, where one whose code
 * is held asks in the first few (`test:phone-open-ui`, 2026-12-08). Now the read and the code load together.
 */
export function useOpenConversation(session: WebSession, open = true): (() => void) | undefined {
  const client = useWebClient()
  // Opened once per conversation: the row it was opened from changes as the list does, and its batches say more.
  const [opening, setOpening] = useState(session)
  const [failed, setFailed] = useState<WebSession>()
  const [attempt, retry] = useState(0)
  if (opening.row.conversation !== session.row.conversation || opening.owner.stream !== session.owner.stream ||
      opening.row.thread !== session.row.thread || opening.row.session !== session.row.session ||
      opening.row.generation !== session.row.generation) setOpening(session)
  useEffect(() => {
    if (!open) return
    let close: (() => void) | undefined
    let left = false
    void client.conversations().then((conversations) => {
      if (!left) close = conversations.open(opening)
    }).catch(() => {
      if (!left) setFailed(opening)
    })
    return () => {
      left = true
      close?.()
    }
  }, [client, opening, open, attempt])
  if (open && failed === opening) return () => {
    setFailed(undefined)
    retry(n => n + 1)
  }
}
