/**
 * Settings › Integrations › API keys without a window: what a key's row says of its scopes, places, use and expiry;
 * the example and the MCP line made with a new key; the browser's client, whose revoke of a key already gone is done;
 * the section signed out, empty and listing keys; and every old name of the page (`api`, `api-keys`) landing on it.
 */
import assert from "node:assert/strict"
import { createElement, type ReactElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { API_SCOPES, API_SCOPES_DEFAULT, RunStartSchema, type ApiKey } from "@mako/protocol/public-api"
import { TooltipProvider } from "@/components/ui/tooltip"
import { ApiKeysSettings } from "@/components/settings/api-keys"
import { SETTINGS_SECTIONS } from "@/components/settings/settings-dialog"
import { sectionForLink } from "@/components/settings/sections/manifest"
import { curlSnippet, expiresAt, expiryWords, lastUsedWords, madeKey, maskedKey, mcpSnippet, placesWords, scopesWords, type ApiKeysClient } from "@/state/api-keys"
import { webApiKeys } from "@/web-client/api-keys"
import { GatewayError, type Gateway } from "@/web-client/gateway"
import type { JsonValue } from "@mako/host/contracts/json"
import { parseMarkup, textOf } from "./lib/static-markup"

const now = Date.parse("2026-12-09T12:00:00Z")
const day = 86_400_000

// What a key may do, short.
assert.equal(scopesWords(API_SCOPES), "Everything")
assert.equal(scopesWords(API_SCOPES_DEFAULT), "Everything but reasoning")
assert.equal(scopesWords(["runs:read"]), "Read only")
assert.equal(scopesWords(["runs:write", "runs:read"]), "Reads runs and starts runs", "in the contract's order, whatever the key's")
console.log("PASS: scopes in a few words, never their ids")

// Where its runs go: a device by its own name and case, the cloud last, and a device not read yet never called removed.
const devices = [{ id: "d1", name: "build-box" }]
assert.equal(placesWords(["cloud"], devices), "Mako's cloud")
assert.equal(placesWords(["cloud", "device:d1"], devices), "build-box and Mako's cloud")
assert.equal(placesWords(["device:gone"], devices), "A removed device")
assert.equal(placesWords(["device:d1"], undefined), "One of your devices")
console.log("PASS: places by device name, the cloud last; unread devices aren't called removed")

// Use and expiry.
assert.equal(lastUsedWords({ last_used_at: null }, now), "Never used")
assert.equal(lastUsedWords({ last_used_at: new Date(now - 58 * 60_000).toISOString() }, now), "Last used 58 minutes ago")
assert.equal(lastUsedWords({ last_used_at: new Date(now - day - 60_000).toISOString() }, now), "Last used yesterday")
assert.equal(expiryWords({ expires_at: null }, now), "Never expires")
assert.equal(expiryWords({ expires_at: new Date(now + 24 * day).toISOString() }, now), "Expires in 24 days")
assert.match(expiryWords({ expires_at: new Date(now - 9 * day).toISOString() }, now), /^Expired /)
assert.equal(expiresAt("never", now), null)
assert.equal(expiresAt("30", now), new Date(now + 30 * day).toISOString())
assert.equal(maskedKey({ shown: "mk_live_Q7vR" }), "mk_live_Q7vR••••")
console.log("PASS: last use, never used, expiry and the masked prefix")

// The example runs as it reads: the key in, an Idempotency-Key (which POST /v1/runs requires), the run's events streamed.
const secret = `mk_live_${"A".repeat(43)}`
const curl = curlSnippet(secret)
assert.match(curl, new RegExp(`^export MAKO_API_KEY="${secret}"`))
assert.match(curl, /curl -s https:\/\/api\.runmako\.co\/v1\/runs \\/)
assert.match(curl, /-H "Idempotency-Key: \$\(uuidgen\)"/)
assert.match(curl, /\| jq -r \.id\)/)
// A cloud run always names its repository; the account refuses a start without one.
const started = RunStartSchema.parse(JSON.parse(/-d '(\{.*\})'/.exec(curl)?.[1] ?? "{}"))
assert.equal(started.repo, "owner/name")
assert.match(curl, /curl -N https:\/\/api\.runmako\.co\/v1\/runs\/\$RUN\/events \\\n {2}-H "Authorization: Bearer \$MAKO_API_KEY"$/)
assert.equal(mcpSnippet(secret), `claude mcp add --transport http mako-external https://api.runmako.co/mcp \\\n  --header "Authorization: Bearer ${secret}"`)
console.log("PASS: the example and the MCP line carry the new key")

// The browser's client: a revoke the account answers 404 is done (revoked already); any other refusal is said.
const asked: Array<{ method: string; path: string; body: string | undefined }> = []
let answer: () => JsonValue = () => ({})
const gateway: Pick<Gateway, "rest"> = {
  rest: async (method, path, body) => {
    asked.push({ method, path, body: body === undefined ? undefined : JSON.stringify(body) })
    return answer()
  },
}
const web = webApiKeys(gateway)
answer = () => { throw new GatewayError(404, "No such key.", "c1") }
await web.revoke("6f1c2a4e-0b7d-4c1e-9a2b-3d4e5f6a7b8c")
assert.deepEqual(asked.at(-1), { method: "DELETE", path: "/v1/keys/6f1c2a4e-0b7d-4c1e-9a2b-3d4e5f6a7b8c", body: undefined })
answer = () => { throw new GatewayError(503, "The Mako cloud is busy.", "c2") }
await assert.rejects(web.revoke("x"), /busy/)
const listed: ApiKey = { id: "6f1c2a4e-0b7d-4c1e-9a2b-3d4e5f6a7b8c", name: "CI", shown: "mk_live_Q7vR", scopes: [...API_SCOPES_DEFAULT], places: ["cloud"], repositories: ["*"], max_access: "full", daily_spend_ceiling_usd: null, expires_at: null, created_at: "2026-12-01T00:00:00Z", last_used_at: null }
answer = () => ({ key: { ...listed, scopes: [...listed.scopes], places: [...listed.places], repositories: [...listed.repositories] }, secret, webhook_secret: `whsec_${"B".repeat(43)}` })
const made = await web.make({ name: " CI " })
assert.equal(made.secret, secret)
assert.deepEqual(JSON.parse(asked.at(-1)?.body ?? "null"), { name: "CI", scopes: API_SCOPES_DEFAULT, places: ["cloud"], repositories: ["*"], max_access: "full", daily_spend_ceiling_usd: null, expires_at: null }, "the defaults are sent, the name trimmed")
console.log("PASS: the browser's client makes with the defaults and takes a key already gone as revoked")

// The section: signed out it offers signing in, and the line about OAuth stays under it.
const draw = (element: ReactElement) => textOf(parseMarkup(renderToStaticMarkup(createElement(TooltipProvider, null, element))))
const idle: ApiKeysClient = { list: () => new Promise(() => {}), make: () => new Promise(() => {}), revoke: async () => {} }
const signedOut = draw(createElement(ApiKeysSettings, { client: idle, devices: [], blocked: createElement("p", null, "Sign in to Mako to make keys for its API."), openUrl: () => {} }))
assert.match(signedOut, /Sign in to Mako to make keys for its API\./)
assert.match(signedOut, /MCP clients such as Claude Code, Cursor and Codex sign in with OAuth and need no key\./)
const loading = draw(createElement(ApiKeysSettings, { client: idle, devices: [], openUrl: () => {} }))
assert.match(loading, /Reading your keys…/)
console.log("PASS: signed out the section offers signing in; while the list reads it says so")

// A key shown once is gone when dismissed.
madeKey.show({ key: listed, secret, webhook_secret: "whsec_x" })
assert.equal(madeKey.id(), listed.id)
madeKey.dismiss()
assert.equal(madeKey.id(), undefined)
console.log("PASS: a new key's secret is held until dismissed, then gone")

// The page: API keys is a part of Integrations, and the names people and errors used for it land there.
const integrations = SETTINGS_SECTIONS.find((section) => section.id === "integrations")!
assert.ok(integrations.rows?.some((row) => row.title === "API keys"), "Integrations lists API keys")
for (const link of ["api", "api-keys", "integrations#api-keys"]) assert.equal(sectionForLink(SETTINGS_SECTIONS, link)?.id, "integrations", link)
assert.equal(SETTINGS_SECTIONS.length, 11, "no new page")
console.log("PASS: API keys is part of Integrations, no new page, and `api` and `api-keys` land on it")
