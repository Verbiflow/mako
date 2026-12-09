import { sharedLivePath } from "@mako/protocol/shares"
import { followAgainInMs } from "@mako/protocol"
import { readEventLine } from "@mako/host/contracts/runtime-value"
import type { HeardLiveBatch } from "@mako/host/contracts/live-conversations"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import { applyLiveBatch, hydrateLive } from "@/state/live-recovery"
import { ShareStoppedError, type ShareReader } from "./reader"

/**
 * Follows a shared conversation live, as the gateway relays it (`sharedLivePath`, Server-Sent Events): each update
 * applied as a window applies its host's, the conversation read again each time the stream opens (what went by
 * meanwhile) and whenever the gateway says to (`reread`). A stream that ends is followed again by the browser itself;
 * one the gateway refused is followed again after a backoff, unless the share was stopped, which `stopped` says.
 * Returns how to let it go.
 */
export function followShare(reader: ShareReader, conversation: string, stopped: () => void): () => void {
  let source: EventSource | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let failures = 0
  let done = false
  const end = () => {
    done = true
    clearTimeout(timer)
    source?.close()
  }
  const ended = () => {
    end()
    reader.stopped = true
    stopped()
  }
  const reread = () => void hydrateLive(conversation, true)
  const heard = (line: string) => {
    const head = readEventLine(line)
    if (!head || head.channel !== "event" || head.type !== "live-batch" || head.conversation !== conversation) return
    // SAFETY: the owner's host encoded this line from its own `live-batch` event, whole, and the gateway redacted only
    // its strings.
    const event = JSON.parse(head.payload) as { type: "live-batch"; batch: HeardLiveBatch }
    applyLiveBatch(event.batch)
    // SAFETY: as a window hears it from its host (`HostEvent`'s `live-batch`).
    reader.told(event as Extract<HostEvent, { type: "live-batch" }>)
  }
  const open = () => {
    if (done) return
    const opened = new EventSource(new URL(sharedLivePath(reader.token), reader.origin))
    source = opened
    opened.addEventListener("open", () => {
      failures = 0
      reread()
    })
    // SAFETY: an event the gateway names is a message event, its data the line's text.
    opened.addEventListener("line", (event) => heard((event as MessageEvent<string>).data))
    opened.addEventListener("reread", reread)
    opened.addEventListener("stopped", ended)
    opened.addEventListener("error", () => {
      // Closed for good: the gateway answered with a refusal, not a stream. The share stopped, or its place can't be
      // read just now, which is asked again after a while.
      if (opened.readyState !== EventSource.CLOSED || done) return
      void reader.read().then(
        () => true,
        (error) => !(error instanceof ShareStoppedError)
      ).then((again) => {
        if (!again) return ended()
        timer = setTimeout(open, followAgainInMs(failures++))
      })
    })
  }
  open()
  return end
}
