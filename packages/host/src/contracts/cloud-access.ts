import { z } from "zod"

/**
 * Cloud access: short-lived cloud logins for a project's cloud Threads, with no keys kept anywhere. The account is an
 * OIDC issuer; the person tells their cloud (AWS, Google Cloud, Azure, HashiCorp Vault, or any service that trusts an
 * OIDC issuer) to trust tokens whose subject names the project, and the account says here which role or identity
 * each cloud gives. A cloud machine then holds a 15-minute token for its Thread, renewed before it lapses, and every
 * shell exports what that cloud's own SDKs and CLIs read, so `aws`, `gcloud`, `az` and `vault` work as they are.
 *
 * A project is its GitHub repository (`https://github.com/<owner>/<repo>`), as the cloud names projects elsewhere.
 * One target per cloud per project. The account keeps them; a device reads and changes them with its connection
 * token and keeps none.
 */

/** The clouds, in the order Settings lists them. */
export const CLOUD_KINDS = ["aws", "gcp", "azure", "vault", "oidc"] as const
export type CloudKind = (typeof CLOUD_KINDS)[number]

/** What each is called on screen. */
export const CLOUD_NAMES = { aws: "AWS", gcp: "Google Cloud", azure: "Azure", vault: "Vault", oidc: "Other OIDC" } as const satisfies Record<CloudKind, string>

/** Settings' place for it, as `mako:settings` opens it. */
export const CLOUD_ACCESS_SETTINGS = "cloud-access"

/** How long one token lives: what a trust policy's `exp` allows, and what Settings promises. */
export const CLOUD_TOKEN_MINUTES = 15

/** An IAM role's ARN, as AWS prints one. */
export const AWS_ROLE_ARN = /^arn:aws(-cn|-us-gov)?:iam::\d{12}:role\/[\w+=,.@/-]{1,512}$/
/** A Google workload identity pool provider's full resource name, as the token's audience names it. */
export const GCP_PROVIDER = /^\/\/iam\.googleapis\.com\/projects\/\d+\/locations\/global\/workloadIdentityPools\/[a-z0-9-]{4,32}\/providers\/[a-z0-9-]{4,32}$/
/** An Entra tenant, application or subscription ID. */
export const AZURE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Who may use a target: every Thread of the project, or only these Apexes (by name) and their Fins. Tokens carry the
 * Apex's name as `apex`; the account mints one for a Thread the scope admits and no other.
 */
export const CloudScopeSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("project") }),
  z.object({ kind: z.literal("apexes"), apexes: z.array(z.string().min(1).max(100)).min(1).max(50) }),
]))
export type CloudScope = z.infer<typeof CloudScopeSchema>

const AwsInput = () => z.object({
  kind: z.literal("aws"),
  roleArn: z.string().regex(AWS_ROLE_ARN, "expected an IAM role's ARN: arn:aws:iam::<account>:role/<name>"),
  region: z.string().min(1).max(32).optional(),
  scope: CloudScopeSchema,
})
const GcpInput = () => z.object({
  kind: z.literal("gcp"),
  provider: z.string().regex(GCP_PROVIDER, "expected //iam.googleapis.com/projects/<number>/locations/global/workloadIdentityPools/<pool>/providers/<provider>"),
  serviceAccount: z.string().min(3).max(320).optional(),
  projectId: z.string().min(1).max(64).optional(),
  scope: CloudScopeSchema,
})
const AzureInput = () => z.object({
  kind: z.literal("azure"),
  tenantId: z.string().regex(AZURE_ID, "expected the tenant's ID"),
  clientId: z.string().regex(AZURE_ID, "expected the application's client ID"),
  subscriptionId: z.string().regex(AZURE_ID, "expected a subscription ID").optional(),
  scope: CloudScopeSchema,
})
const VaultInput = () => z.object({
  kind: z.literal("vault"),
  address: z.url({ protocol: /^https$/ }).max(500),
  role: z.string().min(1).max(200),
  /** Where its JWT auth method is mounted; `jwt` when unsaid. */
  mount: z.string().min(1).max(200).optional(),
  namespace: z.string().min(1).max(200).optional(),
  /** The audience its role binds; `vault` when unsaid. */
  audience: z.string().min(1).max(200).optional(),
  scope: CloudScopeSchema,
})
const OidcInput = () => z.object({
  kind: z.literal("oidc"),
  audience: z.string().min(1).max(200),
  scope: CloudScopeSchema,
})

/** A target as the person sets it: which role or identity the cloud gives, and who may use it. */
export const CloudTargetInputSchema = z.lazy(() => z.discriminatedUnion("kind", [AwsInput(), GcpInput(), AzureInput(), VaultInput(), OidcInput()]))
export type CloudTargetInput = z.infer<typeof CloudTargetInputSchema>

/** What the account adds to a saved target: the audience its tokens carry and the subject pattern they match. */
const facts = { audience: z.string().min(1).max(500), subject: z.string().min(1).max(500), updatedAt: z.string() }

export const CloudTargetSchema = z.lazy(() => z.discriminatedUnion("kind", [
  AwsInput().extend(facts),
  GcpInput().extend(facts),
  AzureInput().extend(facts),
  VaultInput().extend(facts),
  OidcInput().extend(facts),
]))
export type CloudTarget = z.infer<typeof CloudTargetSchema>

/** One project and its targets. */
export const CloudAccessProjectSchema = z.lazy(() => z.object({
  repository: z.string().min(1).max(200),
  /** `<owner>/<repo>` in lower case, as subjects name it. */
  project: z.string().min(1).max(200),
  subjects: z.object({
    /** Every Thread of the project: `account/<a>/project/<owner>/<repo>/thread/*`, a pattern for trust policies. */
    thread: z.string().min(1).max(500),
    /** The project itself, exactly (`account/<a>/project/<owner>/<repo>`): what Azure's tokens carry. */
    project: z.string().min(1).max(500),
  }),
  targets: z.array(CloudTargetSchema).max(CLOUD_KINDS.length),
}))
export type CloudAccessProject = z.infer<typeof CloudAccessProjectSchema>

/**
 * The account's answer: its issuer (null where this environment issues no cloud logins yet), the account's ID as
 * subjects name it, and every project with a target, or the one project asked about.
 */
export const CloudAccessAnswerSchema = z.lazy(() => z.object({
  issuer: z.string().min(1).max(500).nullable(),
  account: z.string().max(200),
  projects: z.array(CloudAccessProjectSchema).max(1000),
}))
export type CloudAccessAnswer = z.infer<typeof CloudAccessAnswerSchema>

/** A cloud this environment can't reach yet: nothing to set up. */
export const CLOUD_ACCESS_UNAVAILABLE: CloudAccessAnswer = { issuer: null, account: "", projects: [] }

/**
 * A test of one target: the account mints a one-off token (its Thread `settings-test`), exchanges it with the cloud
 * and throws the credentials away. `identity` is who the cloud says it is; `said`, the cloud's own refusal, safe to
 * show. Other OIDC is `untestable`: only the service knows what it accepts.
 */
export const CloudAccessTestSchema = z.lazy(() => z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), kind: z.string(), identity: z.string().max(2000), checkedAt: z.string() }),
  z.object({
    ok: z.literal(false),
    kind: z.string(),
    reason: z.enum(["not-issuing", "refused", "unreachable", "misconfigured", "untestable"]),
    said: z.string().max(4000),
    checkedAt: z.string(),
  }),
]))
export type CloudAccessTest = z.infer<typeof CloudAccessTestSchema>
