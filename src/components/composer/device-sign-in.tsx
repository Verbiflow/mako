import { useState, type ReactNode } from "react"
import { CopyIcon, ExternalLinkIcon, TriangleAlertIcon } from "lucide-react"
import { Action, FIELD } from "@/components/ui/kit"
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover"
import { Shimmer } from "@/components/ui/shimmer"
import { Spinner } from "@/components/ui/spinner"
import { harnessLabel } from "@/lib/harness-label"
import { cn } from "@/lib/utils"
import { chosenKey } from "@/state/device-harnesses"
import { cancelDeviceSignIn, copyDeviceSignInLink, openDeviceSignInPage, sendDeviceSignInCode, signInOnDevice, useDeviceSignIn, type DeviceSignIn } from "@/state/device-sign-in"

/**
 * A sign-in on another device asked from here, over what it's anchored to (`children`): open while one runs for
 * `device` and `harness`, so the line or row that offered Sign in on <device> shows how it goes. The place picker's
 * rows for an open Thread's move use it as the composer's line does.
 */
export function DeviceSignInAnchor({ device, harness, children }: { device: string; harness: string; children: ReactNode }) {
  const signIn = useDeviceSignIn((state) => state.byKey[chosenKey(device, harness)])
  return (
    <Popover open={signIn !== undefined} onOpenChange={(open) => void (!open && signIn?.phase === "failed" && cancelDeviceSignIn(device, harness))}>
      <PopoverAnchor asChild>{children}</PopoverAnchor>
      {signIn ? (
        <PopoverContent side="top" align="start" sideOffset={8} className="w-96 p-0" data-device-sign-in={signIn.phase} onInteractOutside={(event) => event.preventDefault()}>
          <DeviceSignInCard signIn={signIn} />
        </PopoverContent>
      ) : null}
    </Popover>
  )
}

/**
 * The sign-in under way there: its page opened here (again for a closed tab, or as a link for another browser), and
 * the field for what the page hands back, which goes to the device: the code it shows, or the address the browser
 * ended on, since the harness listening for it runs there, not here.
 */
export function DeviceSignInCard({ signIn }: { signIn: DeviceSignIn }) {
  const label = harnessLabel(signIn.harness)
  const { device, harness, name } = signIn
  if (signIn.phase === "failed")
    return (
      <div role="alert" className="flex items-start gap-2.5 px-3.5 py-3">
        <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-caution" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="text-ui font-medium text-foreground">{label} isn't signed in on {name}</p>
          <p className="mt-0.5 text-label leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">{signIn.message}</p>
          <div className="mt-3 flex flex-wrap gap-1.5">
            <Action
              tone="solid"
              size="xs"
              data-device-sign-in-act="again"
              onClick={() => {
                cancelDeviceSignIn(device, harness)
                void signInOnDevice(device, name, harness)
              }}
            >
              Try again
            </Action>
            <Action size="xs" onClick={() => cancelDeviceSignIn(device, harness)}>
              Dismiss
            </Action>
          </div>
        </div>
      </div>
    )
  const login = signIn.phase === "waiting" ? signIn.login : undefined
  return (
    <div role="status" aria-live="polite" className="flex items-start gap-2.5 px-3.5 py-3">
      <Spinner className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-ui font-medium text-foreground">{login ? `Sign in to ${label} for ${name}` : <Shimmer text={`Opening ${label}'s sign-in on ${name}…`} />}</p>
        {login ? (
          <p className="mt-0.5 text-label leading-relaxed text-muted-foreground">
            Its page opened in your browser. Sign in there, and {label} on {name} runs on that account from now.
          </p>
        ) : null}
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          {login?.url ? (
            <>
              <Action tone="tonal" size="xs" data-device-sign-in-act="open" onClick={() => openDeviceSignInPage(device, harness)}>
                <ExternalLinkIcon className="text-faint" />
                Open sign-in page
              </Action>
              <Action size="xs" onClick={() => void copyDeviceSignInLink(device, harness)}>
                <CopyIcon className="text-faint" />
                Copy link
              </Action>
            </>
          ) : null}
          <Action size="xs" data-device-sign-in-act="cancel" onClick={() => cancelDeviceSignIn(device, harness)}>
            Cancel
          </Action>
        </div>
        {signIn.phase === "waiting" && login?.paste ? <PasteBack device={device} harness={harness} kind={login.paste} sent={signIn.codeSent} /> : null}
      </div>
    </div>
  )
}

function PasteBack({ device, harness, kind, sent }: { device: string; harness: string; kind: "code" | "address"; sent: boolean }) {
  const [value, setValue] = useState("")
  const [sending, setSending] = useState(false)
  if (sent)
    return (
      <p className="mt-3 text-label text-muted-foreground">
        <Shimmer text={kind === "address" ? "Finishing sign-in…" : "Checking the code…"} />
      </p>
    )
  const submit = async () => {
    if (!value.trim() || sending) return
    setSending(true)
    try {
      if (await sendDeviceSignInCode(device, harness, value.trim())) setValue("")
    } finally {
      setSending(false)
    }
  }
  return (
    <form
      className="mt-3 flex flex-col gap-1.5"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <label htmlFor="device-sign-in-paste" className="text-label text-muted-foreground">
        {kind === "address" ? "Then paste the address your browser ended on" : "Then paste the code the page shows"}
      </label>
      <div className="flex items-center gap-1.5">
        <input
          id="device-sign-in-paste"
          data-device-sign-in-paste
          value={value}
          onChange={(event) => setValue(event.target.value)}
          autoComplete="off"
          spellCheck={false}
          maxLength={4096}
          disabled={sending}
          placeholder={kind === "address" ? "http://localhost:…" : "Code"}
          className={cn(FIELD, "h-7 flex-1 px-2 font-mono text-code placeholder:font-sans placeholder:text-ui")}
        />
        <Action tone="solid" size="sm" type="submit" data-device-sign-in-act="send" disabled={!value.trim() || sending}>
          Continue
        </Action>
      </div>
    </form>
  )
}
