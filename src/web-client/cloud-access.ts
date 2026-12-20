import { CloudAccessAnswerSchema, CloudAccessTestSchema, CloudConnectionSchema } from "@mako/host/contracts/cloud-access"
import type { CloudAccessClient } from "@/state/cloud-access"
import type { Gateway } from "./gateway"

/** Settings › Integrations from a browser: the account's through the gateway, as a Mac's host reaches it. */
export function webCloudAccess(gateway: Gateway, accountId: string): CloudAccessClient {
  const path = `/v1/accounts/${encodeURIComponent(accountId)}/cloud-access`
  const one = (id: string) => `${path}/${encodeURIComponent(id)}`
  return {
    read: async () => CloudAccessAnswerSchema.parse(await gateway.rest("GET", path)),
    connect: async (target) => CloudConnectionSchema.parse(await gateway.rest("POST", path, { target })),
    save: async (id, target) => CloudConnectionSchema.parse(await gateway.rest("PUT", one(id), { target })),
    remove: async (id) => void (await gateway.rest("DELETE", one(id))),
    test: async (id, repository) => CloudAccessTestSchema.parse(await gateway.rest("POST", `${one(id)}/test`, repository ? { repository } : {})),
  }
}
