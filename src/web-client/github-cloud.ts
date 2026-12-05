import { GitHubCloudAccountAnswerSchema, GitHubDevicePollSchema, GitHubDeviceStartSchema } from "@mako/host/contracts/github-sign-in"
import type { GitHubCloud } from "@/state/github-cloud"
import type { Gateway } from "./gateway"

/** Connect GitHub from a browser or a phone: Mako's GitHub App's device flow through the gateway, as a Mac's host reaches it. */
export function webGitHubCloud(gateway: Gateway, accountId: string): GitHubCloud {
  const path = `/v1/accounts/${encodeURIComponent(accountId)}/github-account`
  const flow = (id: string) => `${path}/device/${encodeURIComponent(id)}`
  return {
    read: async () => GitHubCloudAccountAnswerSchema.parse(await gateway.rest("GET", path)).github,
    startDevice: async () => GitHubDeviceStartSchema.parse(await gateway.rest("POST", `${path}/device`)),
    pollDevice: async (id) => GitHubDevicePollSchema.parse(await gateway.rest("POST", flow(id))),
    cancelDevice: async (id) => void (await gateway.rest("DELETE", flow(id))),
    openUrl: (url) => void window.open(url, "_blank", "noopener"),
  }
}
