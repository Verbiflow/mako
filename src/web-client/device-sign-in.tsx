import { useEffect, useRef, useState } from "react"
import { ExternalLinkIcon } from "lucide-react"
import { errorMessage } from "@mako/host/contracts/error-message"
import { followPlaceSignIn, PlaceSignInStartedSchema, PlaceSignInWaitedSchema, PLACE_SIGN_IN_WAIT_MS, type PlaceSignInInput, type PlaceSignInLogin, type PlaceSignInWait } from "@mako/host/contracts/place-sign-in"
import { Spinner } from "@/components/ui/spinner"
import { webHarnessLabel } from "./labels"
import { macCall, type HostCalling } from "./start"

type Phase = { kind: "starting" } | { kind: "waiting"; login: PlaceSignInLogin; sent: boolean } | { kind: "failed"; why: string }

/**
 * A harness signed in on one of the person's devices from this browser or phone (`contracts/place-sign-in.ts`): the
 * device runs the harness's own sign-in, its page is a link here, and what the page hands back (its code, or the
 * address the browser ended on) goes to the device. Begun as it shows; `onDone` once it ended signed in, so the sheet
 * reads the device's harnesses again, and `onDismiss` when the person stops it.
 */
export function DeviceSignIn({ gateway, webDeviceId, deviceId, name, harness, onDone, onDismiss }: { gateway: HostCalling; webDeviceId: string; deviceId: string; name: string; harness: string; onDone: () => void; onDismiss: () => void }) {
  const [phase, setPhase] = useState<Phase>({ kind: "starting" })
  const [typed, setTyped] = useState("")
  const [attempt, setAttempt] = useState(0)
  // What the sign-in's calls and ends reach, as they stand: a re-render keeps the sign-in under way, and only another
  // device, harness or the person's Try again (`attempt`) begins another.
  const reach = useRef({ gateway, webDeviceId, onDone, onDismiss })
  useEffect(() => {
    reach.current = { gateway, webDeviceId, onDone, onDismiss }
  })
  const label = webHarnessLabel(harness)
  const act = (input: PlaceSignInInput) => macCall<unknown>(gateway, webDeviceId, deviceId, "mako:place-sign-in", [input])
  useEffect(() => {
    let current = true
    let id: string | undefined
    const call = (channel: "mako:place-sign-in" | "mako:place-sign-in-wait", input: PlaceSignInInput | PlaceSignInWait) => macCall<unknown>(reach.current.gateway, reach.current.webDeviceId, deviceId, channel, [input])
    void (async () => {
      try {
        const { login } = PlaceSignInStartedSchema.parse(await call("mako:place-sign-in", { action: "start", harness }))
        id = login.id
        if (!current) return
        setPhase({ kind: "waiting", login, sent: false })
        const end = await followPlaceSignIn(async () => PlaceSignInWaitedSchema.parse(await call("mako:place-sign-in-wait", { id: login.id, waitMs: PLACE_SIGN_IN_WAIT_MS })), () => !current)
        if (!current || !end) return
        // Ended there: nothing left to cancel when it's put away.
        id = undefined
        if (end.kind === "failed") setPhase({ kind: "failed", why: end.why })
        else if (end.kind === "signed-in") reach.current.onDone()
        else reach.current.onDismiss()
      } catch (error) {
        if (current) setPhase({ kind: "failed", why: errorMessage({ error }) })
      }
    })()
    return () => {
      current = false
      if (id) void call("mako:place-sign-in", { action: "cancel", id }).catch(() => undefined)
    }
  }, [deviceId, harness, attempt])
  if (phase.kind === "failed")
    return (
      <div role="alert" className="flex flex-col gap-2 px-3 py-2" data-device-sign-in="failed">
        <p className="text-ui text-foreground">{label} isn't signed in on {name}</p>
        <p className="text-label text-muted-foreground [overflow-wrap:anywhere]">{phase.why}</p>
        <div className="flex gap-2">
          <button type="button" className="web-button" onClick={() => setAttempt((at) => at + 1)}>
            Try again
          </button>
          <button type="button" className="web-button" onClick={onDismiss}>
            Dismiss
          </button>
        </div>
      </div>
    )
  if (phase.kind === "starting")
    return (
      <p className="flex items-center gap-2 px-3 py-2 text-ui text-muted-foreground" data-device-sign-in="starting">
        <Spinner className="size-4" /> Opening {label}'s sign-in on {name}…
      </p>
    )
  const { login, sent } = phase
  const send = async () => {
    const code = typed.trim()
    if (!code) return
    try {
      await act({ action: "code", id: login.id, code })
      setTyped("")
      setPhase({ kind: "waiting", login, sent: true })
    } catch (error) {
      setPhase({ kind: "failed", why: errorMessage({ error }) })
    }
  }
  return (
    <div className="flex flex-col gap-2 px-3 py-2" data-device-sign-in="waiting" role="status" aria-live="polite">
      <p className="text-ui text-foreground">Sign in to {label} for {name}</p>
      <p className="text-label text-muted-foreground">Sign in on its page, and {label} on {name} runs on that account from now.</p>
      {login.url ? (
        <a href={login.url} target="_blank" rel="noreferrer" className="web-button inline-flex w-fit items-center gap-1.5" data-device-sign-in-page>
          <ExternalLinkIcon className="size-4" /> Open sign-in page
        </a>
      ) : null}
      {login.paste && !sent ? (
        <form
          className="flex gap-2 pt-1"
          onSubmit={(event) => {
            event.preventDefault()
            void send()
          }}
        >
          <input value={typed} onChange={(event) => setTyped(event.target.value)} placeholder={login.paste === "address" ? "The address your browser ended on" : "The code the page shows"} aria-label={login.paste === "address" ? "The address your browser ended on" : "The code the page shows"} autoCapitalize="off" autoCorrect="off" spellCheck={false} className="web-field" data-device-sign-in-paste />
          <button type="submit" disabled={!typed.trim()} className="web-button shrink-0">
            Continue
          </button>
        </form>
      ) : null}
      {sent ? (
        <p className="flex items-center gap-2 text-label text-muted-foreground">
          <Spinner className="size-3.5" /> Checking with {name}…
        </p>
      ) : null}
      <button type="button" className="pressable w-fit text-label text-faint" onClick={onDismiss}>
        Cancel
      </button>
    </div>
  )
}
