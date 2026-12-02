import { CLOUD_ACCESS_UNAVAILABLE, CloudAccessAnswerSchema, CloudAccessTestSchema, CloudConnectionSchema } from "@mako/host/contracts/cloud-access"
import type { CloudAccessClient } from "@/state/cloud-access"
import { GatewayError, type Gateway } from "./gateway"

/** Settings › Cloud access from a browser: the account's through the gateway, as a Mac's host reaches it. */
export function webCloudAccess(gateway: Gateway, accountId: string): CloudAccessClient {
  const path = `/v1/accounts/${encodeURIComponent(accountId)}/cloud-access`
  const one = (id: string) => `${path}/${encodeURIComponent(id)}`
  return {
    read: async () => {
      try {
        return CloudAccessAnswerSchema.parse(await gateway.rest("GET", path))
      } catch (error) {
        // A cloud that doesn't know the route issues no cloud logins yet, as the host says it.
        if (error instanceof GatewayError && error.status === 404) return CLOUD_ACCESS_UNAVAILABLE
        throw error
      }
    },
    connect: async (target) => CloudConnectionSchema.parse(await gateway.rest("POST", path, { target })),
    save: async (id, target) => CloudConnectionSchema.parse(await gateway.rest("PUT", one(id), { target })),
    remove: async (id) => void (await gateway.rest("DELETE", one(id))),
    test: async (id, repository) => CloudAccessTestSchema.parse(await gateway.rest("POST", `${one(id)}/test`, repository ? { repository } : {})),
  }
}
