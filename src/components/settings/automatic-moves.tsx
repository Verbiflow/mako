import { useEffect, useState } from "react"
import { ChevronUpIcon, PlusIcon, XIcon } from "lucide-react"
import { finLogin, finLoginName } from "@mako/host/contracts/fin-tuning"
import { routingSettings, type LimitApproval } from "@mako/host/contracts/limit-policy"
import { ModelList } from "@/components/composer/agent-model-picker"
import { Action, SettingRow, Toggle } from "@/components/ui/kit"
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSub, MenuSubContent, MenuSubTrigger, MenuTrigger } from "@/components/ui/menu"
import { accountLabel } from "@/lib/account-health"
import { harnessLabel } from "@/lib/harness-label"
import { accounts, useAccounts } from "@/state/accounts"
import { limitApproval } from "@/state/fin-defaults"
import { usePreferenceScope } from "@/state/preference"
import { useFinProfile } from "./use-fin-profile"

export function AutomaticMoves() {
  const scope = usePreferenceScope()
  const listed = useAccounts(state => state.accounts)
  const providers = useAccounts(state => state.providers)
  const [saved, setSaved] = useState<LimitApproval>()
  const [draft, setDraft] = useState<LimitApproval>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  useEffect(() => {
    if (!scope.localScope || scope.localScope === "local") return
    void limitApproval(scope).then(setSaved, () => setError("Reopen Settings to check your approvals."))
  }, [scope])
  if (!saved) return error || scope.localScope === "local"
    ? <p className="px-1 text-label text-muted-foreground">{error || "Sign in to Mako to approve automatic moves on this device."}</p>
    : null
  const choices = listed.flatMap(entry => {
    const { harness } = entry
    const login = finLogin(entry)
    if (!login || entry.missing || entry.signedOut || entry.removing || entry.source === "model-provider" ||
        !providers.some(info => info.provider === harness && info.mode === "selectable")) return []
    const peers = listed.filter(row => row.harness === harness)
    if (finLoginName(peers, login) !== entry.name) return []
    return [{ harness, login, label: harnessLabel(harness) + " · " + accountLabel(entry, peers) }]
  })
  const changed = draft && JSON.stringify({ ...draft, ...routingSettings(draft) }) !== JSON.stringify({ ...saved, ...routingSettings(saved) })
  const { interchangeable, fins } = draft ?? saved
  const available = choices.filter(item => !interchangeable.some(row => row.login === item.login))
  const destinations = choices.filter(item => !fins.some(row => row.harness === item.harness))
  const { accountRouting, modelRouting } = routingSettings(draft ?? saved)
  const accountApproved = interchangeable.some(item => interchangeable.filter(row => row.harness === item.harness).length > 1)
  async function save() {
    if (!draft) return
    setBusy(true)
    try {
      setSaved(await limitApproval(scope, draft))
      setDraft(undefined)
      setError("")
    } catch {
      setError("Couldn’t save these choices. Reopen Settings to review the latest list.")
    } finally { setBusy(false) }
  }
  return (
    <div className="flex flex-col gap-2 px-1 text-ui">
      <div className="flex items-center justify-between gap-2">
        <h4 className="font-medium">Routing on this device</h4>
        {!draft && <Action size="xs" onClick={() => { accounts.load(); setDraft({ ...saved, accountRouting, modelRouting }) }}>Configure</Action>}
      </div>
      <div className="divide-y divide-hairline">
        <SettingRow title="Account routing" description={!accountRouting ? "Keep the current login." : accountApproved ? "Use approved logins at a plan limit. Keep the same model." : "Offer another login for the same model. You choose before it switches."}>
          <Toggle label="Account routing" on={accountRouting} disabled={busy} onChange={() => setDraft({ ...(draft ?? saved), accountRouting: !accountRouting, modelRouting })} />
        </SettingRow>
        <SettingRow title="Model routing" description={!modelRouting ? "Keep the current model unless you choose another." : fins.length > 1 ? "Unattended Fins can follow your approved order at a plan limit." : "Choose at least two models on different harnesses for unattended Fins."}>
          <Toggle label="Model routing" on={modelRouting} disabled={busy} onChange={() => setDraft({ ...(draft ?? saved), accountRouting, modelRouting: !modelRouting })} />
        </SettingRow>
      </div>
      {draft && <fieldset disabled={busy} className="flex min-w-0 flex-col gap-2">
        {(accountRouting || modelRouting) && <p className="text-label text-muted-foreground">Automatic moves require approval. They carry the conversation and may use the new login’s credits.</p>}
        {accountRouting && <>
        <h4 className="mt-1 font-medium">Same model, another login</h4>
        <p className="text-label text-muted-foreground">Choose at least two logins for the same harness. Threads and Fins can switch between them in Accounts order.</p>
        {interchangeable.map(item => (
          <div key={item.login} className="flex items-center gap-2">
            <span className="flex-1 truncate">{choices.find(row => row.login === item.login)?.label ?? harnessLabel(item.harness) + " · Unavailable login"}</span>
            <Action size="xs" aria-label="Remove login" onClick={() => setDraft({ ...draft, interchangeable: interchangeable.filter(row => row !== item) })}><XIcon /></Action>
          </div>
        ))}
        <Menu modal={false}>
          <MenuTrigger asChild><Action className="self-start" size="xs"><PlusIcon />Add login</Action></MenuTrigger>
          <MenuContent align="start">
            {!available.length && <MenuLabel>No other verified logins</MenuLabel>}
            {available.map(({ harness, login, label }) => <MenuItem key={login} onSelect={() => setDraft({ ...draft, interchangeable: [...interchangeable, { harness, login }] })}>{label}</MenuItem>)}
          </MenuContent>
        </Menu>
        </>}
        {modelRouting && <>
        <h4 className="mt-2 font-medium">Another harness for unattended Fins</h4>
        <p className="text-label text-muted-foreground">Add the starting login and model first, then a different harness. A Fin on this list can move only to a later entry, after trying interchangeable logins.</p>
        {fins.map((item, index) => (
          <div key={item.harness} className="flex items-center gap-2">
            <span className="text-muted-foreground">{index + 1}</span>
            <span className="flex-1 truncate">{choices.find(row => row.login === item.login)?.label ?? harnessLabel(item.harness) + " · Unavailable login"} · {item.model}</span>
            {index > 0 && <Action size="xs" aria-label="Move up" onClick={() => setDraft({ ...draft, fins: fins.toSpliced(index - 1, 2, item, fins[index - 1]!) })}><ChevronUpIcon /></Action>}
            <Action size="xs" aria-label="Remove model and login" onClick={() => setDraft({ ...draft, fins: fins.filter(row => row !== item) })}><XIcon /></Action>
          </div>
        ))}
        <Menu modal={false}>
          <MenuTrigger asChild><Action className="self-start" size="xs"><PlusIcon />Add login and model</Action></MenuTrigger>
          <MenuContent align="start">
            {!destinations.length && <MenuLabel>No other verified harnesses</MenuLabel>}
            {destinations.map(({ harness, login, label }) => <MenuSub key={login}>
              <MenuSubTrigger>{label}</MenuSubTrigger>
              <MenuSubContent className="w-[21rem]">
                <DestinationModels harness={harness} login={login}
                  onChoose={model => setDraft({ ...draft, fins: [...fins, { harness, login, model }] })} />
              </MenuSubContent>
            </MenuSub>)}
          </MenuContent>
        </Menu>
        </>}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {(fins.length > 0 || interchangeable.length > 0) && <Action size="xs" className="mr-auto" onClick={() => setDraft({ ...draft, fins: [], interchangeable: [] })}>Clear all</Action>}
          <Action size="xs" onClick={() => { setDraft(undefined); setError("") }}>Cancel</Action>
          <Action size="xs" disabled={!changed} onClick={() => void save()}>{(accountRouting && accountApproved) || (modelRouting && fins.length > 1) ? "Approve moves" : "Save"}</Action>
        </div>
        {error && <p role="alert" className="text-label">{error}</p>}
      </fieldset>}
    </div>
  )
}

/** Discovery starts only when the submenu mounts, and uses the login being approved. */
export function DestinationModels({ harness, login, onChoose }: { harness: string; login: string; onChoose(model: string): void }) {
  const { profile, failure, refresh } = useFinProfile(harness, login, undefined)
  return <ModelList harness={harness} profile={profile} failure={failure} retry={refresh} named={false} selected={undefined} onChoose={onChoose} />
}
