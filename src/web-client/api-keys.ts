import { ApiKeyCreatedSchema, ApiKeyCreateSchema, ApiKeyListSchema, KEYS_PATH } from "@mako/protocol/public-api"
import type { ApiKeysClient } from "@/state/api-keys"
import { GatewayError, type Gateway } from "./gateway"

/** Settings › Integrations › API keys from a browser: the account's keys through the gateway, as this browser's sign-in. */
export function webApiKeys(gateway: Pick<Gateway, "rest">): ApiKeysClient {
  return {
    list: async () => ApiKeyListSchema.parse(await gateway.rest("GET", KEYS_PATH)).data,
    make: async (create) => ApiKeyCreatedSchema.parse(await gateway.rest("POST", KEYS_PATH, ApiKeyCreateSchema.parse(create))),
    revoke: async (id) => {
      try {
        await gateway.rest("DELETE", `${KEYS_PATH}/${encodeURIComponent(id)}`)
      } catch (error) {
        // One the account no longer has was revoked already, which is the end this asks for.
        if (!(error instanceof GatewayError && error.status === 404)) throw error
      }
    },
  }
}
