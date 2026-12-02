import { z } from "zod"

/**
 * Cloud access: short-lived cloud logins for the account's cloud Threads, with no keys kept anywhere. The account is an
 * OIDC issuer; the person tells their cloud (AWS, Google Cloud, Azure, HashiCorp Vault, or any service that trusts an
 * OIDC issuer) once to trust tokens whose subject names their account, and connects here which role or identity each
 * cloud gives. Every cloud Thread, Apex and Fin of the account then holds a 15-minute token, renewed before it lapses,
 * and every shell exports what that cloud's own SDKs and CLIs read, so `aws`, `gcloud`, `az` and `vault` work as they
 * are. A connection may be narrowed to some projects or Apexes; by default it's the whole account's.
 *
 * A project is named as subjects name it: `<owner>/<repo>` of its GitHub repository, in lower case. Several
 * connections of one cloud may be kept (a role of its own for one project, say): a Thread uses the narrowest one that
 * admits it (projects named, then Apexes named, then the whole account), the newest on a tie. The account keeps them;
 * a device reads and changes them with its connection token and keeps none.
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

/** A project as subjects and scopes name it: `<owner>/<repo>`, lower case. */
export const CLOUD_PROJECT = /^[a-z0-9_.-]+\/[a-z0-9_.-]+$/

/** `https://github.com/Acme/Web(.git)` as a scope names it: `acme/web`. */
export function cloudProjectOf(repository: string): string {
  return repository.replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, "").toLowerCase()
}

/**
 * Who may use a connection: with neither list, every cloud Thread, Apex and Fin of the account; `projects` keeps it to
 * those projects' Threads, `apexes` to those Apexes (by name) and their Fins, and both to Threads that are both.
 * Tokens carry the project, and the Apex's name as `apex`; the account mints one for a Thread the scope admits and no
 * other.
 */
export const CloudScopeSchema = z.lazy(() => z.strictObject({
  projects: z.array(z.string().regex(CLOUD_PROJECT, "expected <owner>/<repo>")).min(1).max(50).optional(),
  apexes: z.array(z.string().trim().min(1).max(60)).min(1).max(20).optional(),
}))
export type CloudScope = z.infer<typeof CloudScopeSchema>

/** The whole account's scope. */
export const EVERYONE: CloudScope = {}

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

/** A connection as the person sets it: which role or identity the cloud gives, and who may use it. */
export const CloudConnectionInputSchema = z.lazy(() => z.discriminatedUnion("kind", [AwsInput(), GcpInput(), AzureInput(), VaultInput(), OidcInput()]))
export type CloudConnectionInput = z.infer<typeof CloudConnectionInputSchema>

/**
 * What the account adds to a saved connection: its ID, the audience its tokens carry, and the subjects its trust
 * matches (`account/<a>/*`, or one `account/<a>/project/<owner>/<repo>/*` a project named; Azure's exactly,
 * `account/<a>` or `account/<a>/project/<owner>/<repo>`).
 */
const facts = { id: z.string().min(1).max(100), audience: z.string().min(1).max(500), subjects: z.array(z.string().min(1).max(500)).min(1).max(50), updatedAt: z.string() }

export const CloudConnectionSchema = z.lazy(() => z.discriminatedUnion("kind", [
  AwsInput().extend(facts),
  GcpInput().extend(facts),
  AzureInput().extend(facts),
  VaultInput().extend(facts),
  OidcInput().extend(facts),
]))
export type CloudConnection = z.infer<typeof CloudConnectionSchema>

/** The most connections an account keeps. */
export const CLOUD_CONNECTIONS_MAX = 50

/**
 * The account's answer: its issuer (null where this environment issues no cloud logins yet), the account's ID as
 * subjects name it, the subjects a whole-account trust matches (`account`, a pattern; `azure`, exact), and every
 * connection, in the order Settings lists them.
 */
export const CloudAccessAnswerSchema = z.lazy(() => z.object({
  issuer: z.string().min(1).max(500).nullable(),
  account: z.string().max(200),
  subjects: z.object({ account: z.string().max(500), azure: z.string().max(500) }),
  connections: z.array(CloudConnectionSchema).max(200),
}))
export type CloudAccessAnswer = z.infer<typeof CloudAccessAnswerSchema>

/** A cloud this environment can't reach yet: nothing to set up. */
export const CLOUD_ACCESS_UNAVAILABLE: CloudAccessAnswer = { issuer: null, account: "", subjects: { account: "", azure: "" }, connections: [] }

/**
 * A test of one connection: the account mints a one-off token (Thread `settings-test` of the project named, or the
 * connection's first), exchanges it with the cloud and throws the credentials away. `identity` is who the cloud says it is; `said`, the cloud's own refusal, safe to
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
