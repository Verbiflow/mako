import type { JsonValue } from "@mako/host/contracts/json"
import type { PreferenceValues } from "@mako/host/contracts/preferences"
import { getMako, hasBridge } from "@/lib/bridge"
import { prefsStore, setPref, type Prefs } from "@/state/prefs"
import { applyProjectOrder } from "@/state/project-order"
import { applyProjectIcons } from "@/state/repo-avatars"
import { applyModelOrder } from "@/state/model-order"
import { applyUsagePrices } from "@/state/usage-prices"
import { applyCloudSpend } from "@/state/cloud-spend"
import { NO_APEX_PLACES } from "@mako/host/contracts/apex-places"
import { noteAgentAppearance, undoneAppearance } from "@/state/appearance"

/** Undo of an agent's change of palette: what was in effect before it, as the person's own choice. */
export function undoAppearance(): void {
  const appearance = prefsStore.get().appearance
  if (appearance?.by) setPref("appearance", undoneAppearance(appearance))
}

/**
 * The preferences that follow the person's account (`contracts/preferences.ts`) as this window shows them. The host
 * keeps them for the account; this window applies what it says and hands it the person's changes: the theme, the
 * keyboard's chords and each harness's model defaults, chosen here, are every window's and every Mac's, the web app's
 * and the phone's too, and so are the order the rail's projects were dragged to and the Apexes' folders.
 */

/** One preference this window keeps in its own prefs and the account keeps for every device. */
type Followed = {
  name: "theme" | "appearance" | "appearance.saved" | "keybindings" | "models.defaults" | "rail.apexes" | "limits.autoReset" | AgentSwitch
  read: () => JsonValue
  apply: (values: PreferenceValues) => void
  /** Whether this window's value is the person's to offer the account: an empty one is Mako's defaults. */
  chosen: () => boolean
}

/** The person's "Agents may …" switches, each off by default and the account's: a change an agent proposes applies at once while it's on. */
type AgentSwitch = "agents.addTools" | "agents.addServers" | "agents.editRules" | "agents.editHooks"

function agentSwitch(name: AgentSwitch, key: "agentsAddTools" | "agentsAddServers" | "agentsEditRules" | "agentsEditHooks"): Followed {
  return {
    name,
    read: () => prefsStore.get()[key],
    apply: (values) => values[name] !== undefined && setIfChanged(key, values[name]),
    chosen: () => prefsStore.get()[key],
  }
}

const FOLLOWED: Followed[] = [
  {
    name: "theme",
    read: () => prefsStore.get().theme,
    apply: (values) => values.theme !== undefined && setIfChanged("theme", values.theme),
    chosen: () => true,
  },
  {
    // The palette: an agent's change is said once with Undo (`noteAgentAppearance`), where this window is in sight.
    name: "appearance",
    read: () => prefsStore.get().appearance,
    apply: (values) => {
      const before = prefsStore.get().appearance
      const after = values.appearance
      if (after === undefined) return
      setIfChanged("appearance", after)
      noteAgentAppearance(before, after, () => undoAppearance())
    },
    chosen: () => prefsStore.get().appearance !== null,
  },
  {
    name: "appearance.saved",
    read: () => prefsStore.get().savedThemes,
    apply: (values) => values["appearance.saved"] !== undefined && setIfChanged("savedThemes", values["appearance.saved"]),
    chosen: () => prefsStore.get().savedThemes.length > 0,
  },
  {
    name: "keybindings",
    read: () => prefsStore.get().keybindings,
    apply: (values) => values.keybindings !== undefined && setIfChanged("keybindings", values.keybindings),
    chosen: () => Object.keys(prefsStore.get().keybindings).length > 0,
  },
  {
    name: "models.defaults",
    read: () => prefsStore.get().providerSettings,
    apply: (values) => values["models.defaults"] !== undefined && setIfChanged("providerSettings", values["models.defaults"]),
    chosen: () => Object.keys(prefsStore.get().providerSettings).length > 0,
  },
  {
    // The rail's Apex folders, their order and the sort: kept here too, so a window reads them before the host answers.
    name: "rail.apexes",
    read: () => prefsStore.get().railApexes,
    apply: (values) => values["rail.apexes"] !== undefined && setIfChanged("railApexes", values["rail.apexes"]),
    chosen: () => JSON.stringify(prefsStore.get().railApexes) !== JSON.stringify(NO_APEX_PLACES),
  },
  agentSwitch("agents.addTools", "agentsAddTools"),
  agentSwitch("agents.addServers", "agentsAddServers"),
  agentSwitch("agents.editRules", "agentsEditRules"),
  agentSwitch("agents.editHooks", "agentsEditHooks"),
  {
    // On by default: only the person's Off is theirs to offer the account.
    name: "limits.autoReset",
    read: () => prefsStore.get().autoResetCredits,
    apply: (values) => values["limits.autoReset"] !== undefined && setIfChanged("autoResetCredits", values["limits.autoReset"]),
    chosen: () => !prefsStore.get().autoResetCredits,
  },
]

/** What the host said last of each, as JSON: a change to prefs that only applies it isn't the person's, and isn't sent. */
const applied = new Map<string, string>()
let following = false

function setIfChanged<K extends keyof Prefs>(key: K, value: Prefs[K]): void {
  if (JSON.stringify(prefsStore.get()[key]) !== JSON.stringify(value)) setPref(key, value)
}

export function applyPreferences(values: PreferenceValues): void {
  applyProjectOrder(values["rail.projectOrder"])
  applyProjectIcons(values["rail.projectIcons"])
  applyModelOrder(values["models.order"])
  applyUsagePrices(values["usage.prices"])
  applyCloudSpend(values["cloud.dailySpendCents"])
  // One the account holds none of: this window keeps its own until the person chooses one somewhere.
  for (const followed of FOLLOWED) {
    if (values[followed.name] === undefined) continue
    applied.set(followed.name, JSON.stringify(values[followed.name]))
    followed.apply(values)
  }
}

/**
 * Reads the host's preferences, after offering it this window's choices once (edited at an unknown time, so the
 * account keeps any the person made anywhere else over them), and from then on sends the person's changes.
 */
export async function loadPreferences(): Promise<void> {
  if (!hasBridge()) return
  const mako = getMako()
  // The theme is always offered, so its answer is every preference the account holds.
  for (const followed of FOLLOWED) if (followed.chosen()) applyPreferences(await mako.offerPreference(followed.name, followed.read(), 0))
  if (following) return
  following = true
  const last = new Map(FOLLOWED.map((followed) => [followed.name, JSON.stringify(followed.read())]))
  prefsStore.subscribe(() => {
    for (const followed of FOLLOWED) {
      const next = JSON.stringify(followed.read())
      if (next === last.get(followed.name)) continue
      last.set(followed.name, next)
      if (next === applied.get(followed.name)) continue
      applied.set(followed.name, next)
      void mako.setPreference(followed.name, followed.read()).then(applyPreferences, () => {
        // A fixture desk refuses the write, and a host that went away is asked again by the bridge once it's back: the
        // window shows the choice either way, and the host's next word on the preferences replaces it.
      })
    }
  })
}
