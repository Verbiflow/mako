import {
  AWS_ROLE_ARN,
  CLOUD_ACCESS_UNAVAILABLE,
  CloudTargetInputSchema,
  type CloudAccessAnswer,
  type CloudAccessProject,
  type CloudAccessTest,
  type CloudKind,
  type CloudTarget,
  type CloudTargetInput,
} from "@mako/host/contracts/cloud-access"

/**
 * Cloud access for `?mock` and the fixture page: a fake issuer and account, `acme/web` with AWS for every Thread and
 * Vault for its Release Apex, `acme/api` with Google Cloud, whose test is refused in Google's words. `cloud-access=`
 * `unavailable` is an environment that issues no cloud logins, `failed` can't be read, `empty` has no targets yet.
 * Saves are checked as the account checks them and answer after a moment; a role ARN ending `refused` is refused.
 */
export function mockCloudAccess() {
  const scene = new URLSearchParams(globalThis.location?.search).get("cloud-access")
  const issuer = "https://api.example.com/oidc"
  const gcpProject = "acme-prod"
  const account = "acct_7Hq2xR"
  const subjects = (project: string) => ({ thread: `account/${account}/project/${project}/thread/*`, project: `account/${account}/project/${project}` })
  const at = (daysAgo: number) => new Date(Date.UTC(2026, 10, 30) - daysAgo * 86_400_000).toISOString()
  const facts = (project: string, input: CloudTargetInput): CloudTarget => {
    const subject = input.kind === "azure" ? subjects(project).project : subjects(project).thread
    const audience = input.kind === "aws" ? "sts.amazonaws.com" : input.kind === "gcp" ? `https:${input.provider}` : input.kind === "azure" ? "api://AzureADTokenExchange" : input.kind === "vault" ? input.audience ?? "vault" : input.audience
    return { ...input, audience, subject, updatedAt: new Date().toISOString() }
  }
  const make = (project: string, targets: CloudTargetInput[], daysAgo = 2): CloudAccessProject => ({
    repository: `https://github.com/${project}`,
    project,
    subjects: subjects(project),
    targets: targets.map((target) => ({ ...facts(project, target), updatedAt: at(daysAgo) })),
  })
  const projects: CloudAccessProject[] = scene === "empty" ? [] : [
    make("acme/web", [
      { kind: "aws", roleArn: "arn:aws:iam::123456789012:role/mako-acme-web", region: "us-west-2", scope: { kind: "project" } },
      { kind: "vault", address: "https://vault.acme.example:8200", role: "mako-acme-web", mount: "mako", scope: { kind: "apexes", apexes: ["Release"] } },
    ]),
    make("acme/api", [
      { kind: "gcp", provider: "//iam.googleapis.com/projects/555000111/locations/global/workloadIdentityPools/mako-acme-api/providers/mako", serviceAccount: `deploy@${gcpProject}.iam.gserviceaccount.com`, projectId: gcpProject, scope: { kind: "project" } },
    ], 6),
  ]
  const pause = () => new Promise((resolve) => setTimeout(resolve, 500))
  const one = (repository: string): CloudAccessProject => {
    const project = repository.replace(/^https:\/\/github\.com\//, "").toLowerCase()
    return projects.find((each) => each.repository.toLowerCase() === repository.toLowerCase()) ?? make(project, [])
  }
  return {
    cloudAccess: async (repository?: string): Promise<CloudAccessAnswer> => {
      if (scene === "unavailable") return CLOUD_ACCESS_UNAVAILABLE
      if (scene === "failed") throw new Error("Error invoking remote method 'mako:cloud-access': Error: The Mako cloud didn't answer within 20 seconds.")
      return { issuer, account, projects: repository ? [one(repository)] : projects.filter((each) => each.targets.length) }
    },
    cloudAccessSave: async (repository: string, target: CloudTargetInput): Promise<CloudAccessProject> => {
      await pause()
      const input = CloudTargetInputSchema.parse(target)
      if (input.kind === "aws" && (!AWS_ROLE_ARN.test(input.roleArn) || input.roleArn.endsWith("refused"))) throw new Error("Error invoking remote method 'mako:cloud-access-save': Error: That role is in an AWS partition this account can't use.")
      const project = one(repository)
      const next = { ...project, targets: [...project.targets.filter((each) => each.kind !== input.kind), facts(project.project, input)] }
      projects.splice(0, projects.length, ...projects.filter((each) => each.repository !== project.repository), next)
      return next
    },
    cloudAccessRemove: async (repository: string, kind: CloudKind): Promise<void> => {
      await pause()
      const project = one(repository)
      projects.splice(0, projects.length, ...projects.filter((each) => each.repository !== project.repository), { ...project, targets: project.targets.filter((each) => each.kind !== kind) })
    },
    cloudAccessTest: async (repository: string, kind: CloudKind): Promise<CloudAccessTest> => {
      await pause()
      const checkedAt = new Date().toISOString()
      const target = one(repository).targets.find((each) => each.kind === kind)
      if (!target) return { ok: false, kind, reason: "misconfigured", said: "Nothing is set up for this cloud.", checkedAt }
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
