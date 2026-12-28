import { providerProfileKey, providers, useProviders } from "@/state/providers"
import type { HarnessProfile } from "@/lib/types"
import { finLogin, finLoginName } from "@mako/host/contracts/fin-tuning"
import { CheckIcon, ChevronDownIcon } from "lucide-react"
import { useEffect, useState } from "react"
import { Menu, MenuContent, MenuItem, MenuLabel, MenuTrigger } from "@/components/ui/menu"
import { harnessLabel } from "@/lib/harness-label"
import { accountHealth, accountLabel, healthWords, limitTime } from "@/lib/account-health"
import { accounts, usageKey, useAccounts } from "@/state/accounts"
import { shallowEqual } from "@/state/store"

export function useFinProfile(harness: string | undefined, account: string | undefined, fallback: HarnessProfile | undefined) {
  const name = useAccounts((state) => account ? finLoginName(state.accounts.filter((entry) => entry.harness === harness), account) : undefined)
  const profile = useProviders((state) => harness && name ? state.contexts[providerProfileKey(harness, "", name)] : undefined)
  useEffect(() => {
    if (harness && name) void providers.load(harness, false, "", name).catch(() => {})
  }, [harness, name])
  return account ? profile : fallback
}

interface Choice {
  harness: string
  account: string | undefined
  onChoose(account: string | undefined): void
}

export function FinAccount({ harness, account, onChoose }: Choice) {
  const listed = useAccounts((state) => state.accounts.filter((entry) => entry.harness === harness), shallowEqual)
  const selectable = useAccounts((state) => state.providers.some((entry) => entry.provider === harness && entry.mode === "selectable"))
  const usage = useAccounts((state) => state.usage)
  const cooldowns = useAccounts((state) => state.cooldowns)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { accounts.load() }, [harness])
  if (!account && (!selectable || !listed.length)) return null
  const pickedName = account && finLoginName(listed, account)
  const picked = listed.find((entry) => entry.name === pickedName)
  const label = !account ? "Default account" : picked && selectable && !picked.missing ? accountLabel(picked, listed) : "Unavailable account"
  return (
    <Menu modal={false} onOpenChange={(open) => {
      if (open) {
        setNow(Date.now())
        accounts.load()
      }
    }}>
      <MenuTrigger asChild>
        <button type="button" data-fin-account={harness} aria-label={`Account for ${harnessLabel(harness)} Fins, ${label}`}
          className="pressable flex h-7 min-w-0 max-w-[12rem] items-center gap-1 bg-fill-hover px-2 text-ui hover:bg-fill-selected">
          <span className="truncate">{label}</span>
          <ChevronDownIcon className="size-3 shrink-0 text-faint" />
        </button>
      </MenuTrigger>
      <MenuContent align="end" className="w-[20rem]">
        <MenuLabel>{harnessLabel(harness)} account for Fins</MenuLabel>
        <MenuItem role="menuitemradio" aria-checked={!account} onSelect={() => onChoose(undefined)}>
          <span className="flex-1">Default account</span>
          {!account ? <CheckIcon className="size-3.5" /> : null}
        </MenuItem>
        {selectable && listed.map((entry) => {
          const key = usageKey(harness, entry.name)
          const health = accountHealth({ account: entry, usage: usage[key], cooldowns: cooldowns[key], now })
          const login = finLogin(entry)
          const selected = entry.name === pickedName
          const verified = login && finLoginName(listed, login)
          return (
            <MenuItem key={entry.name} role="menuitemradio" aria-checked={selected}
              disabled={!verified || ["off", "signed-out", "out", "throttled"].includes(health.kind)}
              onSelect={() => onChoose(login)}>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{accountLabel(entry, listed)}</span>
                <span className="text-label text-faint">{verified ? healthWords(health, limitTime) : "Cannot verify this login across devices"}{entry.active ? " · In use" : ""}</span>
              </span>
              {selected ? <CheckIcon className="size-3.5" /> : null}
            </MenuItem>
          )
        })}
      </MenuContent>
    </Menu>
  )
}
