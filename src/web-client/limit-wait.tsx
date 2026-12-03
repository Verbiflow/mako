import { useLimitLine, type LimitLine } from "@/state/limit-continue"
import { limitTime } from "@/lib/account-health"
import { harnessLabel } from "@/lib/harness-label"
import { hitWords } from "@mako/host/contracts/limit-window"

/** The desk's limit line in the phone's dock: what's out and until when, and the one click to another account. */
export function LimitContinueCard() {
  const line = useLimitLine()
  return line ? <LimitContinueLine line={line} /> : null
}

/** The line's words: when it goes (which stays whole), and whose account is out (which gives way first). */
function lineWords(line: LimitLine, now = Date.now()) {
  const who = line.from ?? harnessLabel(line.harness)
  if (line.throttle) return { when: `Trying again at ${limitTime(line.at, now)}`, who: `${harnessLabel(line.harness)} is rate limited for a moment` }
  return {
    when: line.until !== undefined ? `Out until ${limitTime(line.until, now)}` : `Out · checking again at ${limitTime(line.at, now)}`,
    who: line.window ? hitWords(who, line.window) : `${who} is out of usage`,
  }
}

export function LimitContinueLine({ line, now }: { line: LimitLine; now?: number }) {
  const account = line.places.find((place) => place.why === "account")
  const words = lineWords(line, now)
  return (
    <div className="mx-auto flex w-full max-w-content items-center gap-2 px-4 py-1 text-label text-faint" data-usage-limit-wait={line.at} data-limit-continue={account?.label} aria-busy={line.busy || undefined}>
      <span className="shrink-0">{words.when}</span>
      <span className="min-w-0 truncate">· {words.who}</span>
      {account && !line.throttle ? <>
        <span aria-hidden>·</span>
        <button type="button" className="web-quiet-button shrink-0" disabled={line.busy} onClick={() => line.continueAt(account.place)}>Continue on {account.label.split("@")[0]}</button>
      </> : null}
    </div>
  )
}
