import { useEffect, useState } from "react"
import { Check, ListCard, SettingRow } from "@/components/ui/kit"
import { telemetry } from "@/state/telemetry"
import type { TelemetryChoice, TelemetryOff, TelemetryState } from "@mako/host/contracts/telemetry"

const OFF = {
  environment: "Off: DO_NOT_TRACK or MAKO_TELEMETRY is set where Mako runs.",
  fixture: "Off: this is a fixture desk, which sends nothing.",
  "no-cloud": "Off: this build has no Mako cloud to send to.",
} satisfies Record<TelemetryOff, string>

/** What this install tells Mako, and the two switches that stop it. */
export function PrivacySection() {
  const [state, setState] = useState<TelemetryState>()
  const [failed, setFailed] = useState<string>()

  useEffect(() => {
    void telemetry.state().then(setState, () => setFailed("Mako couldn't read these settings. Reopen Settings to try again."))
  }, [])

  const flip = (key: keyof TelemetryChoice) => {
    if (!state) return
    const choice = { [key]: !state[key] }
    setState({ ...state, ...choice })
    setFailed(undefined)
    void telemetry.choose(choice).then(setState, () => {
      setState(state)
      setFailed("That change wasn't saved. Try again.")
    })
  }

  const disabled = !state || Boolean(state.off)
  return (
    <div id="send-mako" className="flex scroll-mt-9 flex-col gap-2">
      <p className="text-ui text-muted-foreground">
        Mako never sends prompts, replies or file contents in these reports. Both choices are on by default.
      </p>
      <ListCard>
        <SettingRow title="Usage analytics" description="Share which agents, models, modes and features you use, how long turns take and how they end.">
          <Check label="Usage analytics" checked={state?.usage ?? false} disabled={disabled} onChange={() => flip("usage")} />
        </SettingRow>
        <SettingRow title="Error reports" description="Share crash messages, stack traces, types of agent output Mako couldn’t read and response times for Mako cloud requests.">
          <Check label="Error reports" checked={state?.errors ?? false} disabled={disabled} onChange={() => flip("errors")} />
        </SettingRow>
      </ListCard>
      <details className="text-label leading-relaxed text-muted-foreground">
        <summary className="cursor-pointer py-1 text-ui text-foreground">How Mako handles these reports</summary>
        <p>Usage counts follow your account when signed in. Otherwise Mako uses a one-way hash of this computer’s ID.</p>
        <p>Mako strips file paths, email addresses and secrets from error reports. Neither report includes file or folder names, Thread titles, repository names or branch names.</p>
        <p>Turning off either report also discards any unsent reports of that kind.</p>
      </details>
      {state?.off ? <p className="text-label text-faint">{OFF[state.off]}</p> : null}
      {failed ? (
        <p role="alert" className="text-label text-destructive">
          {failed}
        </p>
      ) : null}
    </div>
  )
}
