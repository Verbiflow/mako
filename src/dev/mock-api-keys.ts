import { ApiKeyCreateSchema, API_KEY_SHOWN, WEBHOOK_SECRET_PREFIX, type ApiKey, type ApiKeyCreate, type ApiKeyCreated } from "@mako/protocol/public-api"
import { MOCK_MACHINES } from "./mock-cloud-account"

/**
 * API keys for `?mock` and the fixture page: a CI key used an hour ago, one an MCP client made through OAuth, one that
 * reaches the build box and expires soon, and one that ran out. `api-keys=empty` is an account with none, `failed` one
 * whose list can't be read. A key made answers after a moment with a made-up secret (random, never a real key); a name
 * ending "refused" is refused in the account's words. Revoking answers after a moment.
 */
export function mockApiKeys() {
  const scene = new URLSearchParams(globalThis.location?.search).get("api-keys")
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
  const ahead = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString()
  const key = (fields: Partial<ApiKey> & Pick<ApiKey, "id" | "name" | "shown" | "created_at">): ApiKey => ({
    scopes: ["runs:read", "runs:write", "apexes:handoff", "threads:any"],
    places: ["cloud"],
    repositories: ["*"],
    max_access: "full",
    daily_spend_ceiling_usd: null,
    expires_at: null,
    last_used_at: null,
    ...fields,
  })
  const keys: ApiKey[] = scene === "empty" ? [] : [
    key({ id: "6f1c2a4e-0b7d-4c1e-9a2b-3d4e5f6a7b8c", name: "CI for acme/web", shown: "mk_live_Q7vR", created_at: ago(60 * 24 * 12), last_used_at: ago(58) }),
    key({ id: "0a9b8c7d-6e5f-4a3b-8c1d-2e3f4a5b6c7d", name: "Claude.ai", shown: "mk_live_h2Lw", scopes: ["runs:read", "runs:write", "apexes:handoff"], created_at: ago(60 * 24 * 3), last_used_at: ago(60 * 26) }),
    key({ id: "4b5c6d7e-8f9a-4b1c-8d2e-3f4a5b6c7d8e", name: "Nightly evals", shown: "mk_live_zP0x", places: [`device:${MOCK_MACHINES.online}`, "cloud"], max_access: "auto", expires_at: ahead(24), created_at: ago(60 * 5) }),
    key({ id: "9c8b7a6f-5e4d-4c3b-9a1f-0e9d8c7b6a5f", name: "Old deploy script", shown: "mk_live_bT4k", scopes: ["runs:read"], expires_at: ago(60 * 24 * 9), created_at: ago(60 * 24 * 120), last_used_at: ago(60 * 24 * 40) }),
  ]
  const pause = () => new Promise((resolve) => setTimeout(resolve, 450))
  const random = (length: number) => {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
    return [...crypto.getRandomValues(new Uint8Array(length))].map((byte) => alphabet[byte % 64]).join("")
  }
  return {
    apiKeys: async (): Promise<ApiKey[]> => {
      await pause()
      if (scene === "failed") throw new Error("Error invoking remote method 'mako:api-keys': Error: The Mako cloud didn't answer within 20 seconds.")
      return [...keys]
    },
    apiKeyMake: async (create: ApiKeyCreate): Promise<ApiKeyCreated> => {
      await pause()
      const input = ApiKeyCreateSchema.parse(create)
      if (input.name.endsWith("refused")) throw new Error("Error invoking remote method 'mako:api-key-make': Error: This account keeps at most 50 keys. Revoke one you don't use, then make this one.")
      const secret = `mk_live_${random(43)}`
      const made = key({ ...input, id: crypto.randomUUID(), shown: secret.slice(0, API_KEY_SHOWN), created_at: new Date().toISOString() })
      keys.unshift(made)
      return { key: made, secret, webhook_secret: `${WEBHOOK_SECRET_PREFIX}${random(43)}` }
    },
    apiKeyRevoke: async (id: string): Promise<void> => {
      await pause()
      const at = keys.findIndex((each) => each.id === id)
      if (at >= 0) keys.splice(at, 1)
    },
  }
}
