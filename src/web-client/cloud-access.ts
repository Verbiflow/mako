import { CLOUD_ACCESS_UNAVAILABLE, CloudAccessAnswerSchema, CloudAccessProjectSchema, CloudAccessTestSchema } from "@mako/host/contracts/cloud-access"
import type { CloudAccessClient } from "@/state/cloud-access"
import { GatewayError, type Gateway } from "./gateway"

/** Settings › Cloud access from a browser: the account's through the gateway, as a Mac's host reaches it. */
export function webCloudAccess(gateway: Gateway, accountId: string): CloudAccessClient {
  const path = `/v1/accounts/${encodeURIComponent(accountId)}/cloud-access`
  return {
    read: async (repository) => {
      try {
        return CloudAccessAnswerSchema.parse(await gateway.rest("GET", repository ? `${path}?repository=${encodeURIComponent(repository)}` : path))
      } catch (error) {
        // A cloud that doesn't know the route issues no cloud logins yet, as the host says it.
        if (error instanceof GatewayError && error.status === 404) return CLOUD_ACCESS_UNAVAILABLE
        throw error
      }
    },
    save: async (repository, target) => CloudAccessProjectSchema.parse(await gateway.rest("PUT", path, { repository, target })),
    remove: async (repository, kind) => void (await gateway.rest("DELETE", `${path}?repository=${encodeURIComponent(repository)}&kind=${encodeURIComponent(kind)}`)),
    test: async (repository, kind) => CloudAccessTestSchema.parse(await gateway.rest("POST", `${path}/test`, { repository, kind })),
  }
}
