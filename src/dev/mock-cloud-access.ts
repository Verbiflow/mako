import {
  AWS_ROLE_ARN,
  CLOUD_ACCESS_UNAVAILABLE,
  CLOUD_CONNECTIONS_MAX,
  CloudConnectionInputSchema,
  type CloudAccessAnswer,
  type CloudAccessTest,
  type CloudConnection,
  type CloudConnectionInput,
} from "@mako/host/contracts/cloud-access"
import { subjectsFor } from "@/lib/cloud-access-setup"

/**
 * Cloud access for `?mock` and the fixture page: a fake issuer and account, AWS for the whole account and a role of its
 * own for `acme/api`, Vault for the Release Apex, Google Cloud whose test is refused in Google's words. `cloud-access=`
 * `unavailable` is an environment that issues no cloud logins, `failed` can't be read, `empty` has no connections yet.
 * Saves are checked as the account checks them and answer after a moment; a role ARN ending `refused` is refused.
 */
export function mockCloudAccess() {
  const scene = new URLSearchParams(globalThis.location?.search).get("cloud-access")
  const issuer = "https://api.example.com/oidc"
  const gcpProject = "acme-prod"
  const account = "acct_7Hq2xR"
  const at = (daysAgo: number) => new Date(Date.UTC(2026, 10, 30) - daysAgo * 86_400_000).toISOString()
  let made = 0
  const facts = (input: CloudConnectionInput, id = `c-${(++made).toString(16).padStart(12, "0")}`, updatedAt = new Date().toISOString()): CloudConnection => {
    const audience = input.kind === "aws" ? "sts.amazonaws.com" : input.kind === "gcp" ? `https:${input.provider}` : input.kind === "azure" ? "api://AzureADTokenExchange" : input.kind === "vault" ? input.audience ?? "vault" : input.audience
    return { ...input, id, audience, subjects: subjectsFor(input.kind, account, input.scope), updatedAt }
  }
  const connections: CloudConnection[] = scene === "empty" ? [] : [
    facts({ kind: "aws", roleArn: "arn:aws:iam::123456789012:role/mako-cloud-access", region: "us-west-2", scope: {} }, undefined, at(6)),
    facts({ kind: "aws", roleArn: "arn:aws:iam::123456789012:role/mako-acme-api-deploy", region: "us-west-2", scope: { projects: ["acme/api"] } }, undefined, at(3)),
    facts({ kind: "gcp", provider: "//iam.googleapis.com/projects/555000111/locations/global/workloadIdentityPools/mako/providers/mako", serviceAccount: `mako-cloud-access@${gcpProject}.iam.gserviceaccount.com`, projectId: gcpProject, scope: {} }, undefined, at(6)),
    facts({ kind: "vault", address: "https://vault.acme.example:8200", role: "mako", mount: "mako", scope: { apexes: ["Release"] } }, undefined, at(2)),
  ]
  const pause = () => new Promise((resolve) => setTimeout(resolve, 500))
  const checked = (target: CloudConnectionInput) => {
    const input = CloudConnectionInputSchema.parse(target)
    if (input.kind === "aws" && (!AWS_ROLE_ARN.test(input.roleArn) || input.roleArn.endsWith("refused"))) throw new Error("Error invoking remote method 'mako:cloud-access-save': Error: That role is in an AWS partition this account can't use.")
    return input
  }
  return {
    cloudAccess: async (): Promise<CloudAccessAnswer> => {
      if (scene === "unavailable") return CLOUD_ACCESS_UNAVAILABLE
      if (scene === "failed") throw new Error("Error invoking remote method 'mako:cloud-access': Error: The Mako cloud didn't answer within 20 seconds.")
      return { issuer, account, subjects: { account: `account/${account}/*`, azure: `account/${account}` }, connections: [...connections] }
    },
    cloudAccessConnect: async (target: CloudConnectionInput): Promise<CloudConnection> => {
      await pause()
      if (connections.length >= CLOUD_CONNECTIONS_MAX) throw new Error(`Error invoking remote method 'mako:cloud-access-connect': Error: An account keeps at most ${CLOUD_CONNECTIONS_MAX} cloud connections`)
      const connection = facts(checked(target))
      connections.push(connection)
      return connection
    },
    cloudAccessSave: async (id: string, target: CloudConnectionInput): Promise<CloudConnection> => {
      await pause()
      const index = connections.findIndex((each) => each.id === id)
      if (index < 0) throw new Error("Error invoking remote method 'mako:cloud-access-save': Error: No such cloud connection")
      const connection = facts(checked(target), id)
      connections.splice(index, 1, connection)
      return connection
    },
    cloudAccessRemove: async (id: string): Promise<void> => {
      await pause()
      connections.splice(0, connections.length, ...connections.filter((each) => each.id !== id))
    },
    cloudAccessTest: async (id: string): Promise<CloudAccessTest> => {
      await pause()
      const checkedAt = new Date().toISOString()
      const target = connections.find((each) => each.id === id)
      if (!target) return { ok: false, kind: "aws", reason: "misconfigured", said: "No such cloud connection.", checkedAt }
      const { kind } = target
      switch (target.kind) {
        case "aws": return { ok: true, kind, identity: `${target.roleArn.replace(":iam::", ":sts::").replace(":role/", ":assumed-role/")}/mako-settings-test`, checkedAt }
        case "gcp": return { ok: false, kind, reason: "refused", said: "Permission 'iam.serviceAccounts.getAccessToken' denied on resource (or it may not exist).", checkedAt }
        case "azure": return { ok: true, kind, identity: `Application ${target.clientId} in tenant ${target.tenantId}`, checkedAt }
        case "vault": return { ok: true, kind, identity: `Vault entity for ${target.role} (policies: default, deploy)`, checkedAt }
        case "oidc": return { ok: false, kind, reason: "untestable", said: "Only the service can check its tokens.", checkedAt }
      }
    },
  }
}
