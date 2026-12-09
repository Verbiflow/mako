import { useEffect, useState } from "react"
import { PlaceHarnessesSchema, type PlaceHarness } from "@mako/host/contracts/place-harnesses"
import { AccountUsageAnswerSchema, ACCOUNT_USAGE_PATH, latestLimits, type UsageLimitReading } from "@mako/protocol/account-usage"
import { errorMessage } from "@mako/host/contracts/error-message"
import { Action, Chip } from "@/components/ui/kit"
import { Shimmer } from "@/components/ui/shimmer"
import { AccountRowFrame, WindowMeters } from "@/components/settings/account-rows"
import { ACCOUNT_ROWS_ROOT, QUIET_USE, webRowEnd } from "@/lib/account-rows"
import { limitTime } from "@/lib/account-health"
import { spanWords } from "@/lib/usage-pool"
import { planText } from "@/lib/usage-window"
import { useMinuteClock } from "@/lib/minute-clock"
import { cn } from "@/lib/utils"
import { useAccountList } from "./account-list"
import { useWebClient } from "./client"
import { WebHarnessIcon } from "./harness-icon"
import { webHarnessLabel } from "./labels"
import { awakeMacs, type DevicePlace } from "./places"
import { Group, Row } from "./settings-rows"
import { macCall } from "./start"
import { DeviceSignIn } from "./device-sign-in"

type Mac = DevicePlace

/** A Mac's harnesses as it answers for them: still asking, what it said, or why it couldn't say. */
type Reading = { kind: "asking" } | { kind: "read"; harnesses: PlaceHarness[] } | { kind: "failed"; why: string }

/**
 * Settings › Accounts in a browser and on the phone: each Mac that's on, a block a harness as the desk draws it, its
 * accounts in view with what each has left (the account's latest readings, `latestLimits`). Using another account for
 * new Threads there is one press here (`mako:place-sign-in` `use`); a harness not signed in is signed in there from here,
 * its page opened on this device and only the page's code going back (`DeviceSignIn`). Keys and new accounts are kept
 * on the Mac, so adding one is in its own Settings.
 */
export function AgentsSettings() {
  const list = useAccountList((state) => state)
  const client = useWebClient()
  const macs = awakeMacs(list)
  const [limits, setLimits] = useState<UsageLimitReading[]>([])
  useEffect(() => {
    let current = true
    void client.gateway.rest("GET", ACCOUNT_USAGE_PATH).then(
      (body) => current && setLimits(latestLimits(AccountUsageAnswerSchema.parse(body))),
      // Without readings the rows have no meters; nothing else changes.
      // Without readings the rows have no meters; nothing else changes.
      () => undefined
    )
    return () => {
      current = false
    }
  }, [client])
  if (!macs.length)
    return (
      <Group title="Agents" footer="Each Mac signs in to its own agents. Turn on a Mac to see them here.">
        <Row label="No Mac is on" detail="Agents are signed in on a Mac, and read from it while it's on." />
      </Group>
    )
  return (
    <div className="@container flex flex-col gap-6" {...{ [ACCOUNT_ROWS_ROOT]: "" }}>
      {macs.map((mac) => <MacAgents key={mac.deviceId} mac={mac} limits={limits} />)}
    </div>
  )
}

function MacAgents({ mac, limits }: { mac: Mac; limits: readonly UsageLimitReading[] }) {
  const client = useWebClient()
  const [reading, setReading] = useState<Reading>({ kind: "asking" })
  const [asked, setAsked] = useState(0)
  useEffect(() => {
    let current = true
    void macCall<unknown>(client.gateway, client.deviceId, mac.deviceId, "mako:place-harnesses", []).then(
      (said) => current && setReading({ kind: "read", harnesses: PlaceHarnessesSchema.parse(said).harnesses }),
      (error) => current && setReading({ kind: "failed", why: errorMessage({ error }) })
    )
    return () => {
      current = false
    }
  }, [client, mac.deviceId, asked])
  return (
    <section className="flex flex-col gap-2" aria-label={`Agents on ${mac.name}`}>
      <h2 className="text-label font-medium text-faint">Agents on {mac.name}</h2>
      {reading.kind === "asking" ? (
        <p className="bg-raised px-4 py-3 text-label text-muted-foreground"><Shimmer text={`Asking ${mac.name}…`} /></p>
      ) : reading.kind === "failed" ? (
        <p className="bg-raised px-4 py-3 text-label text-muted-foreground [overflow-wrap:anywhere]">{reading.why}</p>
      ) : (
        <div role="list" aria-label={`Agents on ${mac.name}`} className="flex flex-col gap-2">
          {reading.harnesses.map((harness) => (
            <HarnessBlock key={harness.harness} mac={mac} harness={harness} limits={limits} onChanged={() => setAsked((at) => at + 1)} />
          ))}
        </div>
      )}
      <p className="text-label text-faint">Keys and new accounts are added on {mac.name}, in its Settings › Accounts. Plans and spend are in Usage.</p>
    </section>
  )
}

function HarnessBlock({ mac, harness, limits, onChanged }: { mac: Mac; harness: PlaceHarness; limits: readonly UsageLimitReading[]; onChanged: () => void }) {
  const client = useWebClient()
  const now = useMinuteClock()
  const [signingIn, setSigningIn] = useState(false)
  const [using, setUsing] = useState<string | undefined>(undefined)
  const [refused, setRefused] = useState<string | undefined>(undefined)
  const label = webHarnessLabel(harness.harness)
  const several = harness.accounts.length > 1
  const use = async (name: string) => {
    setUsing(name)
    setRefused(undefined)
    try {
      await macCall<unknown>(client.gateway, client.deviceId, mac.deviceId, "mako:place-sign-in", [{ action: "use", harness: harness.harness, name }])
      onChanged()
    } catch (error) {
      setRefused(errorMessage({ error }))
    } finally {
      setUsing(undefined)
    }
  }
  const slot = !harness.installed ? <span className="text-label text-faint">Not installed on {mac.name}</span>
    : signingIn ? <Chip tone="attention"><span className="size-1.5 rounded-full bg-current" />Signing in</Chip>
      : harness.ready ? <Chip tone="positive"><span className="size-1.5 rounded-full bg-current" />Ready</Chip>
        : harness.signIn ? <Action size="xs" tone="tonal" onClick={() => setSigningIn(true)}>Sign in</Action>
          : <span className="truncate text-label text-faint">{harness.why ?? `Not signed in on ${mac.name}`}</span>
  return (
    <div role="listitem" aria-label={label} className="bg-raised" data-agent-row={harness.harness} data-agent-state={harness.ready ? "signed-in" : harness.installed ? "not-signed-in" : "not-installed"}>
      <div className="flex min-h-12 items-center gap-3 py-2 pr-3 pl-4">
        <span className="flex size-7 shrink-0 items-center justify-center bg-fill-hover text-muted-foreground">
          <WebHarnessIcon harness={harness.harness} className="size-4" />
        </span>
        <span className="shrink-0 text-ui font-medium">{label}</span>
        <span className="min-w-0 flex-1" />
        {slot}
      </div>
      {signingIn ? (
        <DeviceSignIn gateway={client.gateway} webDeviceId={client.deviceId} deviceId={mac.deviceId} name={mac.name} harness={harness.harness} onDone={() => { setSigningIn(false); onChanged() }} onDismiss={() => setSigningIn(false)} />
      ) : null}
      {harness.installed ? (
        <div role="list" aria-label={`${label} accounts`} className="flex flex-col">
          {harness.accounts.map((account) => {
            const reading = limits.find((each) => each.harness === harness.harness && each.account === account.label)
            const end = webRowEnd(account, several, reading, now)
            const press = end.kind === "use" && using === undefined ? () => void use(account.name) : undefined
            return (
              <AccountRowFrame
                key={account.name}
                rowKey={`${mac.deviceId}:${harness.harness}:${account.name}`}
                label={`${account.label}${account.active && several ? ", used for new Threads" : ""}`}
                endKind={end.kind}
                marked={account.active && several}
                current={account.active}
                identity={<span className="truncate text-ui text-foreground">{account.label}</span>}
                plan={reading?.plan ? planText(reading.plan) : undefined}
                meters={reading?.windows.length ? <WindowMeters windows={reading.windows} now={now} /> : null}
                end={using === account.name ? <Shimmer text="Switching…" className="text-label" />
                  : end.kind === "signed-out" ? <span className="text-label text-caution">Signed out on {mac.name}</span>
                  : end.kind === "out" ? <span className="text-label text-caution">Out until {limitTime(end.until, now)}</span>
                    : end.kind === "resets" ? <span className="text-label text-faint">resets in {spanWords(end.at - now)}</span>
                      : end.kind === "use" ? <Action size="xs" tabIndex={-1} disabled={!press} onClick={press} className={cn(QUIET_USE)}>Use for new Threads</Action>
                        : null}
                use={press}
              />
            )
          })}
        </div>
      ) : null}
      {refused ? <p role="alert" className="px-4 pb-2.5 text-label text-negative [overflow-wrap:anywhere]">{refused}</p> : null}
    </div>
  )
}
