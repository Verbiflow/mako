import { useEffect, useState } from "react"
import type { DeviceGrantAskView, DeviceGrantView, DevicePairingView, DeviceTrustView } from "@mako/host/contracts/device-trust"
import { Action, Eyebrow, ListCard, ListCardRow, Segmented } from "@/components/ui/kit"
import { Spinner } from "@/components/ui/spinner"
import { deviceAskCard } from "@/state/device-ask-card"
import { deviceTrust, useDeviceTrust } from "@/state/device-trust"
import { cn } from "@/lib/utils"

type Mode = DeviceTrustView["mode"]

const MODES: Array<{ value: Mode; label: string }> = [
  { value: "off", label: "Off" },
  { value: "observe", label: "Observe" },
  { value: "enforce", label: "Enforce" },
]

const MODE_WORDS = {
  off: "Threads can use this device without a grant. Other computers still need to be trusted.",
  observe: "Mako logs missing grants and lets calls through. Other computers still need to be trusted.",
  enforce: "A Thread elsewhere needs a grant this device signed. A Thread on one of your trusted devices gets one when it first acts; any other asks you here.",
} satisfies Record<Mode, string>

const POSTURE_WORDS = { "secure-enclave": "Held in the Secure Enclave", keychain: "Held in the system keychain", file: "Held in a file only you can read" } as const
const PLACE_WORDS = { "secure-enclave": "the Secure Enclave", keychain: "the system keychain", file: "a file only you can read" } as const

/** Where a key is held, naming each half where they differ, so a key half in the keychain never reads as all in the enclave. */
function postureWords(key: Pick<NonNullable<DeviceTrustView["key"]>, "posture" | "quantum">): string {
  if (!key.quantum || key.quantum === key.posture) return POSTURE_WORDS[key.posture]
  return `Held in ${PLACE_WORDS[key.posture]}, its post-quantum half in ${PLACE_WORDS[key.quantum]}`
}

const CAP_WORDS = { run: "commands", files: "files", ports: "ports", computer: "screen and browser", "sign-ins": "sign-ins" } as const

const RANK = { off: 0, observe: 1, enforce: 2 } satisfies Record<Mode, number>

function timeLeft(expires: number, now: number): string {
  const ms = expires - now
  if (ms <= 0) return "expired"
  if (ms < 3_600_000) return `${Math.max(1, Math.round(ms / 60_000))} min left`
  if (ms < 86_400_000) return `${Math.round(ms / 3_600_000)} h left`
  const days = Math.round(ms / 86_400_000)
  return `${days} ${days === 1 ? "day" : "days"} left`
}

const spaced = (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`

/**
 * Device grants on this device, in Settings › Devices: its protection (off, observe, enforce), its key and whether it's
 * one of the person's trusted devices, adding a device to them with a code, what waits for an answer here, and every
 * trusted device's grants with their expiry, each revocable. Everything here is this device's own: no other device or
 * Thread can answer for it.
 */
export function DeviceGrantsPanel({ label }: { label: string }) {
  const view = useDeviceTrust((state) => state.view)
  const busy = useDeviceTrust((state) => state.busy)
  const failure = useDeviceTrust((state) => state.failure)
  const readAt = useDeviceTrust((state) => state.readAt ?? 0)
  const [lowering, setLowering] = useState<Mode>()
  useEffect(() => deviceTrust.load(), [])
  if (!view?.available) return null
  const setMode = (mode: Mode) => {
    if (RANK[mode] < RANK[view.mode]) setLowering(mode)
    else void deviceTrust.act({ kind: "mode", mode })
  }
  const listed = view.key?.listed ?? false
  return (
    <div className="flex flex-col gap-2" data-device-grants>
      <Eyebrow>Trusted devices</Eyebrow>
      <ListCard>
        <ListCardRow className="flex flex-col gap-2">
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-ui">Grants for Threads elsewhere</p>
              <p className="text-label text-pretty text-faint">{MODE_WORDS[view.mode]}</p>
            </div>
            <Segmented label="Protection" value={lowering ?? view.mode} options={MODES} disabled={busy !== undefined} onChange={setMode} />
          </div>
          {lowering ? (
            <div data-protection-lowering className="flex animate-enter items-center gap-3">
              <p className="min-w-0 flex-1 text-label text-pretty text-caution">
                Threads can run on {label} without a grant. {lowering === "observe" && "Mako will log missing grants. "}Other computers still need to be trusted.
              </p>
              <Action size="xs" onClick={() => setLowering(undefined)}>Cancel</Action>
              <Action size="xs" tone="danger" onClick={() => void deviceTrust.act({ kind: "mode", mode: lowering }).then(() => setLowering(undefined))}>
                Lower it
              </Action>
            </div>
          ) : null}
        </ListCardRow>
        <ListCardRow className="flex items-center gap-3" data-setting-row="trusted-devices" data-device-key={listed ? "listed" : "unlisted"}>
          <div className="min-w-0 flex-1">
            <p className="text-ui">{listed ? `${label} is one of your trusted devices` : `${label} isn't one of your trusted devices yet`}</p>
            <p className="text-label text-faint">
              {view.key ? postureWords(view.key) : null}
              {listed ? ". It signs its own grants, and can revoke any device's." : ". It signs its own grants; adding it lets it revoke others' and call your other devices."}
            </p>
          </div>
          {listed || view.pairings.some((pairing) => pairing.role === "joining") ? null : (
            <Action size="xs" tone="outline" disabled={busy !== undefined} onClick={() => void deviceTrust.act({ kind: "pair-start" })}>
              {busy === "pair-start:" ? <Spinner /> : null}
              Add {label}
            </Action>
          )}
        </ListCardRow>
        {view.pairings.map((pairing) => (pairing.role === "joining" ? <Joining key={pairing.id} pairing={pairing} label={label} /> : <Approving key={pairing.id} pairing={pairing} busy={busy} />))}
        {view.asks.map((ask) => (ask.call ? <CallAsk key={ask.id} ask={{ ...ask, call: ask.call }} busy={busy} /> : <Ask key={ask.id} ask={ask} label={label} busy={busy} />))}
        {view.actAlways ? (
          <ListCardRow data-act-always className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-ui">Threads elsewhere act here without asking</p>
              <p className="text-label text-pretty text-faint">Below full access, each call that acts on {label} goes ahead and is written down below.</p>
            </div>
            <Action size="xs" disabled={busy !== undefined} onClick={() => void deviceTrust.act({ kind: "act-always", on: false })}>Ask each time</Action>
          </ListCardRow>
        ) : null}
        {view.allowed.map((allowed) => (
          <ListCardRow key={allowed.key} data-act-allowed className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="truncate text-ui">{allowed.label || "A Thread elsewhere"}</p>
              <p className="text-label text-faint">Acts here without asking each call · {timeLeft(allowed.until, readAt)}</p>
            </div>
            <Action size="xs" disabled={busy !== undefined} onClick={() => void deviceTrust.act({ kind: "ask-again", key: allowed.key })}>Ask again</Action>
          </ListCardRow>
        ))}
        {view.refused.map((refused) => (
          <ListCardRow key={refused.key} data-grant-refused={refused.why} className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="truncate text-ui">{refused.label || "A Thread elsewhere"}</p>
              <p className="text-label text-faint">{refused.why === "revoked" ? "You revoked its grant" : "You didn't allow it"}. It isn't asked about again until you allow it.</p>
            </div>
            <Action size="xs" disabled={busy !== undefined} onClick={() => void deviceTrust.act({ kind: "allow-again", key: refused.key })}>Allow again</Action>
          </ListCardRow>
        ))}
        {view.listProblem ? (
          <ListCardRow>
            <p className="text-label text-pretty text-caution">{view.listProblem} {label} keeps the list it read before.</p>
          </ListCardRow>
        ) : null}
      </ListCard>
      <Grants view={view} now={readAt} busy={busy} />
      {failure ? <p role="alert" className="px-1 text-label text-negative">{failure}</p> : null}
    </div>
  )
}

/** This device asked to join: where to go, then the code to type there. */
function Joining({ pairing, label }: { pairing: Extract<DevicePairingView, { role: "joining" }>; label: string }) {
  return (
    <ListCardRow data-pairing="joining" className="flex items-center gap-3">
      <div className="min-w-0 flex-1">
        {pairing.code ? (
          <>
            <p className="text-ui">Type this code on {pairing.by ?? "your trusted device"}</p>
            <p data-pairing-code className="font-mono text-title tracking-widest tabular-nums">{spaced(pairing.code)}</p>
            <p className="text-label text-pretty text-faint">Only type it on a device of yours that you can see. Never type a code someone sent you.</p>
          </>
        ) : (
          <>
            <p className="text-ui">Waiting for a trusted device</p>
            <p className="text-label text-pretty text-faint">On one of your trusted devices, open Settings › Devices and choose Review beside {label}. A code appears here.</p>
          </>
        )}
      </div>
      <Action size="xs" onClick={() => void deviceTrust.act({ kind: "pair-cancel", pairing: pairing.id })}>Cancel</Action>
    </ListCardRow>
  )
}

/** Another device asked to join: review it, then type the code it shows, ticking that it's yours. */
function Approving({ pairing, busy }: { pairing: Extract<DevicePairingView, { role: "trusted" }>; busy: string | undefined }) {
  const [code, setCode] = useState("")
  const [mine, setMine] = useState(false)
  const ready = pairing.answered && pairing.ready
  return (
    <ListCardRow data-pairing="approving" className="flex flex-col gap-2">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-ui">{pairing.name} asks to join your trusted devices</p>
          <p className="text-label text-pretty text-faint">Its name is what it says about itself, and isn't verified. The code it shows is what proves it.</p>
        </div>
        {pairing.answered ? null : (
          <>
            <Action size="xs" onClick={() => void deviceTrust.act({ kind: "pair-cancel", pairing: pairing.id })}>Deny</Action>
            <Action size="xs" tone="outline" disabled={busy !== undefined} onClick={() => void deviceTrust.act({ kind: "pair-answer", pairing: pairing.id })}>Review</Action>
          </>
        )}
      </div>
      {pairing.answered && !ready ? <p className="text-label text-faint">Waiting for {pairing.name} to show its code…</p> : null}
      {ready ? (
        <form
          className="flex animate-enter flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            void deviceTrust.act({ kind: "pair-confirm", pairing: pairing.id, code }).then((done) => done && setCode(""))
          }}
        >
          <div className="flex items-center gap-3">
            <input
              data-pairing-input
              value={code}
              onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
              inputMode="numeric"
              autoComplete="one-time-code"
              aria-label={`The code ${pairing.name} shows`}
              placeholder="123456"
              className="h-8 w-32 bg-raised px-2 font-mono text-ui tracking-widest tabular-nums outline-none focus-visible:ring-1 focus-visible:ring-ring"
            />
            <label className="flex min-w-0 flex-1 items-center gap-2 text-label text-muted-foreground">
              <input data-pairing-mine type="checkbox" checked={mine} onChange={(event) => setMine(event.target.checked)} />
              This is my device, and I can see it now
            </label>
          </div>
          <p className="text-label text-pretty text-faint">Never approve a code someone sent you.{pairing.tries ? " That code didn't match: check it on the other device." : ""}</p>
          <div className="flex justify-end gap-1">
            <Action size="xs" onClick={() => void deviceTrust.act({ kind: "pair-cancel", pairing: pairing.id })}>Deny</Action>
            <Action size="xs" tone="solid" type="submit" disabled={code.length !== 6 || !mine || busy !== undefined}>
              {busy?.startsWith("pair-confirm:") ? <Spinner /> : null}
              Approve
            </Action>
          </div>
        </form>
      ) : null}
    </ListCardRow>
  )
}

/** A call from a Thread elsewhere below full access, as it is, with the agent's reason: the Inbox's card, here too. */
function CallAsk({ ask, busy }: { ask: DeviceGrantAskView & { call: NonNullable<DeviceGrantAskView["call"]> }; busy: string | undefined }) {
  const card = deviceAskCard(ask)
  return (
    <ListCardRow data-call-ask={ask.call.action} className="flex flex-col gap-2">
      <div className="min-w-0">
        <p className="text-ui">{ask.label} {card.want}</p>
        {card.description ? <p className="truncate font-mono text-label text-faint">{card.description}</p> : null}
        <p className="text-label text-pretty text-faint">{card.detail}</p>
      </div>
      <div className="flex flex-wrap justify-end gap-1">
        {card.choices.toReversed().map((choice) => (
          <Action key={choice.answer} size="xs" tone={choice.primary ? "solid" : undefined} disabled={busy !== undefined} onClick={() => void choice.choose()}>{choice.label}</Action>
        ))}
      </div>
    </ListCardRow>
  )
}

/** A Thread elsewhere waiting to use this device: the native prompt's answers, here too. */
function Ask({ ask, label, busy }: { ask: DeviceGrantAskView; label: string; busy: string | undefined }) {
  const answer = (choice: "thread" | "apex" | "deny") => void deviceTrust.act({ kind: "answer", ask: ask.id, answer: choice })
  return (
    <ListCardRow data-grant-ask className="flex flex-col gap-2">
      <div className="min-w-0">
        <p className="text-ui">Let {ask.label} use {label}?</p>
        <p className="text-label text-pretty text-faint">
          {ask.from === "cloud" ? "A Thread in the cloud" : `A Thread on ${ask.place}`} wants to {ask.needs} here.
          {ask.verified ? "" : " Its name was given by Mako's cloud and isn't verified."}
        </p>
      </div>
      <div className="flex flex-wrap justify-end gap-1">
        <Action size="xs" disabled={busy !== undefined} onClick={() => answer("deny")}>Don't allow</Action>
        {ask.apex ? <Action size="xs" tone="outline" disabled={busy !== undefined} onClick={() => answer("apex")}>Allow for this Apex for 30 days</Action> : null}
        <Action size="xs" tone="solid" disabled={busy !== undefined} onClick={() => answer("thread")}>Allow for this Thread</Action>
      </div>
    </ListCardRow>
  )
}

/** Each device's grants, newest first, with what they let a Thread do and how long they have left. */
function Grants({ view, now, busy }: { view: DeviceTrustView; now: number; busy: string | undefined }) {
  const [revokingKey, setRevokingKey] = useState<string>()
  const devices = view.devices.filter((device) => device.you || device.listed || device.grants.length)
  return (
    <ListCard>
      {devices.map((device) => (
        <div key={device.id} data-grants-device={device.id} className="flex flex-col">
          <ListCardRow className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="truncate text-ui font-medium">{device.name}</p>
              <p className="text-label text-faint">
                {device.listed ? "Trusted" : "Not a trusted device"}
                {device.grants.some((grant) => !grant.revoked && grant.expires > now) ? "" : " · no grants"}
              </p>
              {device.standing !== undefined ? (
                <p data-grants-standing={device.standing ? "on" : "off"} className="text-label text-pretty text-faint">
                  {device.standing
                    ? "Its Threads use this device without asking each time, except for your sign-ins."
                    : "Each of its Threads asks before it uses this device."}
                </p>
              ) : null}
            </div>
            {device.standing !== undefined && view.key?.listed ? (
              <Action size="xs" disabled={busy !== undefined} onClick={() => void deviceTrust.act({ kind: "paired", device: device.id, on: !device.standing })}>
                {device.standing ? "Ask for each Thread" : "Allow its Threads"}
              </Action>
            ) : null}
            {!device.you && device.listed && view.key?.listed ? (
              revokingKey === device.id ? (
                <div className="flex animate-enter items-center gap-1">
                  <Action size="xs" onClick={() => setRevokingKey(undefined)}>Cancel</Action>
                  <Action size="xs" tone="danger" disabled={busy !== undefined} onClick={() => void deviceTrust.act({ kind: "remove-key", device: device.id }).then(() => setRevokingKey(undefined))}>
                    Revoke its key
                  </Action>
                </div>
              ) : (
                <Action size="xs" disabled={busy !== undefined} onClick={() => setRevokingKey(device.id)}>Revoke</Action>
              )
            ) : null}
          </ListCardRow>
          {revokingKey === device.id ? (
            <ListCardRow>
              <p className="text-label text-pretty text-caution">
                Takes {device.name}'s key off your trusted devices everywhere: its Threads can no longer use your other devices, and it can't revoke or approve anything. It stays signed in; Remove under Devices signs it out.
              </p>
            </ListCardRow>
          ) : null}
          {device.grants.map((grant) => <GrantRow key={grant.id} grant={grant} now={now} busy={busy} canRevoke={device.you || (view.key?.listed ?? false)} />)}
        </div>
      ))}
    </ListCard>
  )
}

function GrantRow({ grant, now, busy, canRevoke }: { grant: DeviceGrantView; now: number; busy: string | undefined; canRevoke: boolean }) {
  const ended = grant.revoked || grant.expires <= now
  return (
    <ListCardRow data-grant={grant.id} data-grant-state={grant.revoked ? "revoked" : ended ? "expired" : "standing"} className="flex items-center gap-3 pl-6">
      <div className={cn("min-w-0 flex-1", ended && "opacity-60")}>
        <p className="truncate text-label">
          <span className="text-foreground">{grant.label || (grant.scope === "apex" ? "An Apex" : "A Thread")}</span>
          <span className="text-faint"> · {grant.scope === "apex" ? "Apex and its Fins" : "this Thread"}</span>
        </p>
        <p className="truncate text-label text-faint">
          {grant.caps.map((cap) => CAP_WORDS[cap]).join(", ")} · {grant.revoked ? "revoked" : timeLeft(grant.expires, now)}
        </p>
      </div>
      {ended ? null : (
        <div className="flex shrink-0 items-center gap-1">
          {grant.mine && grant.scope === "apex" ? <Action size="xs" disabled={busy !== undefined} onClick={() => void deviceTrust.act({ kind: "renew", grant: grant.id })}>Renew</Action> : null}
          {canRevoke ? (
            <Action size="xs" tone="danger" disabled={busy !== undefined} onClick={() => void deviceTrust.act({ kind: "revoke", grant: grant.id })}>
              {busy === `revoke:${grant.id}` ? <Spinner /> : null}
              Revoke
            </Action>
          ) : null}
        </div>
      )}
    </ListCardRow>
  )
}
