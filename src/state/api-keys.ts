import { useCallback, useEffect, useState } from "react"
import { ACCESS_TIERS } from "@mako/host/contracts/access"
import {
  API_ACCESS,
  API_ACCESS_DEFAULT,
  API_KEY_SHOWN,
  API_SCOPES,
  API_SCOPES_DEFAULT,
  PUBLIC_API_ORIGIN,
  RUNS_PATH,
  type ApiAccess,
  type ApiKey,
  type ApiKeyCreate,
  type ApiKeyCreated,
  type ApiScope,
} from "@mako/protocol/public-api"
import { getMako } from "@/lib/bridge"
import { createHook, createStore } from "@/state/store"
import { said } from "@/state/cloud-access"

/**
 * Settings › Integrations › API keys, the same on the desktop, in a laptop's browser and on a phone: each reaches the
 * account's `/v1/keys` its own way (the Mac through its host, a browser through the gateway), as the person and never
 * as a key. A key's secret comes back once, in `make`'s answer, and is held only until the person says they have it.
 */
export interface ApiKeysClient {
  list(): Promise<ApiKey[]>
  make(create: ApiKeyCreate): Promise<ApiKeyCreated>
  revoke(id: string): Promise<void>
}

/** The desktop's: through this Mac's host, signed in to the account. */
export const desktopApiKeys: ApiKeysClient = {
  list: () => getMako().apiKeys(),
  make: (create) => getMako().apiKeyMake(create),
  revoke: (id) => getMako().apiKeyRevoke(id),
}

/** Where people set up an MCP client, which signs in with OAuth and needs no key. */
export const MCP_DOCS_URL = "https://runmako.co/docs/mcp"
/** The MCP server outside callers add. */
const MCP_URL = `${PUBLIC_API_ORIGIN}/mcp`

/** A device a key can name as a place: one that runs Mako's host, and whether it takes API runs now. */
export interface ApiKeyDevice {
  id: string
  name: string
  accepts: boolean
}

// ------------------------------------------------------------------------------------------------------------- words

/** Each scope as the person reads it, the consent page's own words. */
export const SCOPE_WORDS = {
  "runs:read": "See its runs, their progress and results",
  "runs:write": "Start, continue, answer and stop runs",
  "runs:reasoning": "Read its runs' reasoning, not only their answers",
  "apexes:handoff": "Hand work to your Apexes",
  "threads:any": "Continue Threads it didn't start",
} as const satisfies Record<ApiScope, string>

/** Each scope in a word or two, for a row. */
const SCOPE_SHORT = {
  "runs:read": "reads runs",
  "runs:write": "starts runs",
  "runs:reasoning": "reads reasoning",
  "apexes:handoff": "hands work to Apexes",
  "threads:any": "continues any Thread",
} as const satisfies Record<ApiScope, string>

const listed = (names: readonly string[]) => (names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`)
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((each) => b.includes(each))

/** What a key may do, short: "Everything but reasoning", "Everything", or its scopes in words. */
export function scopesWords(scopes: readonly ApiScope[]): string {
  if (same(scopes, API_SCOPES)) return "Everything"
  if (same(scopes, API_SCOPES_DEFAULT)) return "Everything but reasoning"
  if (same(scopes, ["runs:read"])) return "Read only"
  return capital(listed(API_SCOPES.filter((scope) => scopes.includes(scope)).map((scope) => SCOPE_SHORT[scope])))
}

/**
 * Where a key's runs may go, short: "Mako's cloud", "Studio and Mako's cloud", "a removed device". `devices`: the
 * account's, undefined until read, when a device is "one of your devices" rather than called removed.
 */
export function placesWords(places: readonly string[], devices: readonly Pick<ApiKeyDevice, "id" | "name">[] | undefined): string {
  const names = places.map((place) => {
    if (place === "cloud") return "Mako's cloud"
    const id = place.startsWith("device:") ? place.slice("device:".length) : place
    return devices?.find((device) => device.id === id)?.name ?? (devices ? "a removed device" : "one of your devices")
  })
  // The cloud last, so a row reads "Studio and Mako's cloud".
  const words = listed([...names.filter((name) => name !== "Mako's cloud"), ...names.filter((name) => name === "Mako's cloud")])
  // A device's own name keeps its case; Mako's words start the line with a capital.
  return /^(a removed|one of your)/.test(words) ? capital(words) : words
}

/** An access tier's name and what it means, Mako's own words (`ACCESS_TIERS`). */
export function accessWords(access: ApiAccess): { label: string; summary: string } {
  const tier = ACCESS_TIERS.find((each) => each.tier === access)
  return tier ? { label: tier.label, summary: tier.summary } : { label: access, summary: "" }
}

/** The tiers a key can hold, most permissive first, as the picker lists them. */
export const ACCESS_CHOICES: readonly ApiAccess[] = [...API_ACCESS].reverse()

/** How long a new key lasts, the choices offered. */
export const EXPIRIES = [
  { value: "never", label: "Never", days: null },
  { value: "30", label: "30 days", days: 30 },
  { value: "90", label: "90 days", days: 90 },
  { value: "365", label: "1 year", days: 365 },
] as const
export type Expiry = (typeof EXPIRIES)[number]["value"]

/** When a key made now with `expiry` runs out, as the account takes it; null for never. */
export function expiresAt(expiry: Expiry, now = Date.now()): string | null {
  const days = EXPIRIES.find((each) => each.value === expiry)?.days ?? null
  return days === null ? null : new Date(now + days * 86_400_000).toISOString()
}

const DAY_MS = 86_400_000
const dayFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" })

/** A day as a row says it: "Mar 3, 2027". */
export const dayWords = (at: string) => dayFormat.format(new Date(at))

/** How long ago, in words: "just now", "4 minutes ago", "yesterday", "12 days ago", then the day. */
export function agoWords(at: string, now = Date.now()): string {
  const ms = now - Date.parse(at)
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) return "just now"
  if (minutes < 60) return minutes === 1 ? "a minute ago" : `${minutes} minutes ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return hours === 1 ? "an hour ago" : `${hours} hours ago`
  const days = Math.floor(ms / DAY_MS)
  if (days === 1) return "yesterday"
  if (days < 30) return `${days} days ago`
  return dayWords(at)
}

/** Whether a key has run out. */
export const expired = (key: Pick<ApiKey, "expires_at">, now = Date.now()) => key.expires_at !== null && Date.parse(key.expires_at) <= now

/** When a key runs out, in words: "Never expires", "Expires in 12 days", "Expires Mar 3, 2027", "Expired Mar 3, 2027". */
export function expiryWords(key: Pick<ApiKey, "expires_at">, now = Date.now()): string {
  if (key.expires_at === null) return "Never expires"
  if (expired(key, now)) return `Expired ${dayWords(key.expires_at)}`
  const days = Math.ceil((Date.parse(key.expires_at) - now) / DAY_MS)
  if (days <= 1) return "Expires within a day"
  if (days <= 60) return `Expires in ${days} days`
  return `Expires ${dayWords(key.expires_at)}`
}

/** When a key was last used, in words; never for one nothing has used. */
export const lastUsedWords = (key: Pick<ApiKey, "last_used_at">, now = Date.now()) => (key.last_used_at ? `Last used ${agoWords(key.last_used_at, now)}` : "Never used")

/** A key as its row names it: its first characters, then a mask for the rest. */
export const maskedKey = (key: Pick<ApiKey, "shown">) => `${key.shown.slice(0, API_KEY_SHOWN)}••••`

/** What a new key is made with when nothing under the disclosure is changed: everything but reasoning, the cloud, full access, no expiry. */
const NEVER: Expiry = "never"
export const KEY_DEFAULTS = { scopes: API_SCOPES_DEFAULT, places: ["cloud"], access: API_ACCESS_DEFAULT, expiry: NEVER }

// ---------------------------------------------------------------------------------------------------------- snippets

/** Starts a run with the key and streams what it does, as the README's example, with the key filled in. */
export function curlSnippet(secret: string): string {
  return [
    `export MAKO_API_KEY="${secret}"`,
    "",
    `RUN=$(curl -s ${PUBLIC_API_ORIGIN}${RUNS_PATH} \\`,
    `  -H "Authorization: Bearer $MAKO_API_KEY" \\`,
    `  -H "Content-Type: application/json" -H "Idempotency-Key: $(uuidgen)" \\`,
    `  -d '{"prompt": "Say hello from the Mako API", "repo": "owner/name"}' | jq -r .id)`,
    "",
    `curl -N ${PUBLIC_API_ORIGIN}${RUNS_PATH}/$RUN/events \\`,
    `  -H "Authorization: Bearer $MAKO_API_KEY"`,
  ].join("\n")
}

/** Adds Mako's MCP server to Claude Code with the key, for a client that can't open a browser to sign in. */
export function mcpSnippet(secret: string): string {
  return `claude mcp add --transport http mako-external ${MCP_URL} \\\n  --header "Authorization: Bearer ${secret}"`
}

// ------------------------------------------------------------------------------------------------------------- state

/**
 * The key just made, with its secrets, until the person is done with it: held in this window's memory only, so it
 * outlives Settings changing page but never a reload, and gone for good once dismissed.
 */
interface MadeState {
  made: ApiKeyCreated | null
}
const madeStore = createStore<MadeState>({ made: null })
export const useMadeKey = createHook(madeStore)
export const madeKey = {
  show: (made: ApiKeyCreated) => madeStore.set({ made }),
  dismiss: () => madeStore.set({ made: null }),
  /** The ID of the key shown, if one is. */
  id: () => madeStore.get().made?.key.id,
}

export type ApiKeysPhase =
  | { kind: "loading" }
  | { kind: "ready"; keys: ApiKey[] }
  | { kind: "failed"; message: string; keys?: ApiKey[] }

/** The account's keys, read as the section shows, reading again, and a key made or revoked in place of a read. */
export function useApiKeys(client: ApiKeysClient) {
  const [phase, setPhase] = useState<ApiKeysPhase>({ kind: "loading" })
  const [asked, setAsked] = useState(0)
  useEffect(() => {
    let live = true
    void client.list().then(
      (keys) => live && setPhase({ kind: "ready", keys: newestFirst(keys) }),
      // A view that showed keys keeps them through a read that failed.
      (failure: Error) => live && setPhase((current) => ({ kind: "failed", message: said(failure), ...(current.kind !== "loading" && { keys: current.keys }) })),
    )
    return () => {
      live = false
    }
  }, [client, asked])
  const read = useCallback(() => setAsked((count) => count + 1), [])
  const change = useCallback((keys: (held: ApiKey[]) => ApiKey[]) => {
    setPhase((current) => (current.kind === "loading" ? current : { ...current, keys: newestFirst(keys(current.keys ?? [])) }))
  }, [])
  const added = useCallback((key: ApiKey) => change((held) => [key, ...held.filter((each) => each.id !== key.id)]), [change])
  const dropped = useCallback((id: string) => change((held) => held.filter((each) => each.id !== id)), [change])
  return { phase, read, added, dropped }
}

const newestFirst = (keys: readonly ApiKey[]) => [...keys].sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0))
