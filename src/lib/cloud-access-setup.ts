import { CLOUD_TOKEN_MINUTES, type CloudKind, type CloudScope } from "@mako/host/contracts/cloud-access"

/**
 * What Settings › Cloud access hands the person to paste into their cloud: the trust each cloud needs for the
 * account's Threads (or the projects a connection is narrowed to), as AWS CLI commands, a CloudFormation template,
 * gcloud, az and vault commands, or the bare facts for any other OIDC service. Pure text from the account's issuer
 * and subjects; nothing here reaches a cloud. Values the person hasn't typed yet stand as `<PLACEHOLDERS>` the
 * commands name.
 */

/**
 * What every generator reads: the account's issuer and ID, the subjects a connection's trust matches (`subjectsFor`),
 * and the projects it's narrowed to, if any.
 */
export interface SetupFacts {
  issuer: string
  account: string
  subjects: readonly string[]
  projects?: readonly string[]
}

/** One federated credential, as `az ad app federated-credential create` takes it. */
export interface AzureCredential {
  name: string
  issuer: string
  subject: string
  audiences: string[]
  description: string
}

/** The audience AWS STS takes, and the one Entra's token exchange takes. */
export const AWS_AUDIENCE = "sts.amazonaws.com"
export const AZURE_AUDIENCE = "api://AzureADTokenExchange"
/** The audience a Vault role binds when the person names none. */
export const VAULT_AUDIENCE = "vault"
/** The claims every token carries, in the order the explainer lists them. */
export const TOKEN_CLAIMS = [
  { claim: "iss", says: "the issuer above" },
  { claim: "sub", says: "account/<account>/project/<owner>/<repo>/thread/<thread>" },
  { claim: "sub_hash", says: "the subject's SHA-256, base64url: 43 characters, for Google's 127-byte google.subject" },
  { claim: "aud", says: "the audience the cloud asked for" },
  { claim: "iat, exp", says: `when it was made, and ${CLOUD_TOKEN_MINUTES} minutes later` },
  { claim: "jti", says: "a new ID for each token" },
  { claim: "account, project, repository", says: "whose Thread it is, and its project: owner/repo and its GitHub URL" },
  { claim: "thread, machine", says: "the Thread and the cloud machine it runs on" },
  { claim: "apex, role", says: "the Apex's name for an Apex or its Fins; apex, fin or thread" },
] as const

/**
 * The subjects a connection's trust matches, as the account says them: every Thread of the account
 * (`account/<a>/*`), or of each project named; Azure's exactly, with no pattern (`account/<a>`, or each project's).
 */
export function subjectsFor(kind: CloudKind, account: string, scope: CloudScope): string[] {
  const base = `account/${account}`
  if (kind === "azure") return scope.projects?.length ? scope.projects.map((project) => `${base}/project/${project}`) : [base]
  return scope.projects?.length ? scope.projects.map((project) => `${base}/project/${project}/*`) : [`${base}/*`]
}

/** The whole account's facts for `kind`, and a scope's. */
export function setupFacts(issuer: string, account: string, kind: CloudKind, scope: CloudScope): SetupFacts {
  const facts: SetupFacts = { issuer, account, subjects: subjectsFor(kind, account, scope) }
  if (scope.projects?.length) facts.projects = scope.projects
  return facts
}

/** One subject as a policy's value, or several as a list. */
const oneOrMany = (subjects: readonly string[]): string | string[] => (subjects.length === 1 ? subjects[0]! : [...subjects])

/** How a trust is narrowed by hand, said under each cloud's setup. */
export function narrowingWords(facts: SetupFacts): string {
  return `To narrow it in your cloud, match account/${facts.account}/project/<owner>/<repo>/* for one project, or …/thread/<thread> for one Thread.`
}

/** The issuer as IAM names an OIDC provider and its condition keys: host and path, no scheme or trailing slash. */
export function issuerHost(issuer: string): string {
  return issuer.replace(/^https:\/\//, "").replace(/\/+$/, "")
}

/** Where the issuer's signing keys and discovery document are. */
export function issuerUrls(issuer: string) {
  const base = issuer.replace(/\/+$/, "")
  return { jwks: `${base}/jwks`, discovery: `${base}/.well-known/openid-configuration` }
}

/** `owner/repo` as a name clouds take: lower case letters, digits and dashes, cut to `most`. */
function slug(project: string, most: number): string {
  const name = `mako-${project.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")}`
  return name.slice(0, most).replace(/-+$/, "")
}

/** A name for one project's piece, where a cloud needs one each (Azure's credentials): `mako-acme-web`. */
export function setupName(project: string, most = 64): string {
  return slug(project, most)
}

/** The names Settings suggests, the account's own in each cloud, the same whichever projects use them. */
export const SETUP_NAMES = { awsRole: "mako-cloud-access", gcpPool: "mako", gcpProvider: "mako", gcpServiceAccount: "mako-cloud-access", azureApp: "Mako cloud access", vaultRole: "mako" } as const

/** A shell argument, single-quoted where it needs to be. */
function arg(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`
}

const or = (value: string | undefined, placeholder: string) => (value?.trim() ? value.trim() : placeholder)

/* ------------------------------------------------------------------ */
/* AWS                                                                 */
/* ------------------------------------------------------------------ */

export interface AwsSetup {
  /** The AWS account's 12-digit ID; a placeholder until typed. */
  accountId?: string
  roleName?: string
}

export const AWS_ACCOUNT_ID = /^\d{12}$/

/** The OIDC provider's ARN in the person's AWS account. */
export function awsProviderArn(issuer: string, accountId?: string): string {
  return `arn:aws:iam::${or(accountId, "<AWS_ACCOUNT_ID>")}:oidc-provider/${issuerHost(issuer)}`
}

/** The role's ARN once made, from the account ID and role name: what the setup suggests pasting. */
export function awsRoleArn(setup: AwsSetup): string | undefined {
  return setup.accountId && AWS_ACCOUNT_ID.test(setup.accountId) ? `arn:aws:iam::${setup.accountId}:role/${or(setup.roleName, SETUP_NAMES.awsRole)}` : undefined
}

/** The role's trust policy: Mako's issuer as a federated principal, its audience, and this account's Threads only. */
export function awsTrustPolicy(facts: SetupFacts, setup: AwsSetup): string {
  const host = issuerHost(facts.issuer)
  return JSON.stringify({
    Version: "2012-10-17",
    Statement: [{
      Effect: "Allow",
      Principal: { Federated: awsProviderArn(facts.issuer, setup.accountId) },
      Action: "sts:AssumeRoleWithWebIdentity",
      Condition: {
        StringEquals: { [`${host}:aud`]: AWS_AUDIENCE },
        StringLike: { [`${host}:sub`]: oneOrMany(facts.subjects) },
      },
    }],
  }, null, 2)
}

/**
 * AWS CLI commands that make the OIDC provider (once per AWS account: an existing one is kept) and the role with the
 * trust policy, printing the role's ARN. The role's permissions are the person's to attach.
 */
export function awsCommands(facts: SetupFacts, setup: AwsSetup): string {
  const role = or(setup.roleName, SETUP_NAMES.awsRole)
  return [
    "# 1. Trust Mako's issuer, once per AWS account (an existing provider is kept).",
    `aws iam get-open-id-connect-provider --open-id-connect-provider-arn ${awsProviderArn(facts.issuer, setup.accountId)} >/dev/null 2>&1 ||`,
    `  aws iam create-open-id-connect-provider --url ${arg(facts.issuer)} --client-id-list ${AWS_AUDIENCE}`,
    "",
    `# 2. The role ${facts.projects?.length ? `Threads of ${facts.projects.join(", ")}` : "your account's Threads"} sign in as.`,
    "cat > mako-trust-policy.json <<'JSON'",
    awsTrustPolicy(facts, setup),
    "JSON",
    `aws iam create-role --role-name ${arg(role)} --max-session-duration 3600 \\`,
    "  --assume-role-policy-document file://mako-trust-policy.json \\",
    "  --query Role.Arn --output text",
    "",
    "# 3. Give it the permissions Threads need, for example:",
    `# aws iam attach-role-policy --role-name ${arg(role)} --policy-arn arn:aws:iam::aws:policy/ReadOnlyAccess`,
    "",
  ].join("\n")
}

/**
 * The same as a CloudFormation template: the OIDC provider (unless the account has it already) and the role. Its
 * permissions are left to the person, where the template says so. Pasted into the console or deployed with
 * `aws cloudformation deploy --capabilities CAPABILITY_NAMED_IAM`.
 */
export function awsTemplate(facts: SetupFacts, setup: AwsSetup): string {
  const host = issuerHost(facts.issuer)
  const role = or(setup.roleName, SETUP_NAMES.awsRole)
  const q = (value: string) => JSON.stringify(value)
  const whose = facts.projects?.length ? `Mako cloud Threads of ${facts.projects.join(", ")}` : "your Mako account's cloud Threads"
  return [
    `AWSTemplateFormatVersion: "2010-09-09"`,
    `Description: ${q(`Lets ${whose} sign in with ${CLOUD_TOKEN_MINUTES}-minute credentials. No keys.`)}`,
    "Parameters:",
    "  CreateProvider:",
    "    Type: String",
    `    AllowedValues: ["true", "false"]`,
    `    Default: "true"`,
    `    Description: ${q(`"false" if this AWS account already has the OIDC provider for ${host}.`)}`,
    "Conditions:",
    "  MakeProvider: !Equals [!Ref CreateProvider, \"true\"]",
    "Resources:",
    "  MakoProvider:",
    "    Type: AWS::IAM::OIDCProvider",
    "    Condition: MakeProvider",
    "    Properties:",
    `      Url: ${q(facts.issuer)}`,
    `      ClientIdList: [${q(AWS_AUDIENCE)}]`,
    "  MakoRole:",
    "    Type: AWS::IAM::Role",
    "    Properties:",
    `      RoleName: ${q(role)}`,
    "      MaxSessionDuration: 3600",
    "      AssumeRolePolicyDocument:",
    `        Version: "2012-10-17"`,
    "        Statement:",
    "          - Effect: Allow",
    "            Principal:",
    `              Federated: !If [MakeProvider, !Ref MakoProvider, !Sub ${q(`arn:\${AWS::Partition}:iam::\${AWS::AccountId}:oidc-provider/${host}`)}]`,
    "            Action: sts:AssumeRoleWithWebIdentity",
    "            Condition:",
    "              StringEquals:",
    `                ${q(`${host}:aud`)}: ${q(AWS_AUDIENCE)}`,
    "              StringLike:",
    `                ${q(`${host}:sub`)}: ${facts.subjects.length === 1 ? q(facts.subjects[0]!) : `[${facts.subjects.map(q).join(", ")}]`}`,
    "      # The permissions Threads need are yours to add here: ManagedPolicyArns or Policies.",
    "Outputs:",
    "  RoleArn:",
    "    Value: !GetAtt MakoRole.Arn",
    "",
  ].join("\n")
}

/* ------------------------------------------------------------------ */
/* Google Cloud                                                        */
/* ------------------------------------------------------------------ */

export interface GcpSetup {
  /** The Google Cloud project's ID and number; placeholders until typed. */
  projectId?: string
  projectNumber?: string
  serviceAccount?: string
}

/** The account's workload identity pool and its one provider: a pool of its own, which only this account's tokens pass. */
export function gcpNames() {
  return { pool: SETUP_NAMES.gcpPool, provider: SETUP_NAMES.gcpProvider }
}

/** The provider's full resource name, which tokens carry (after `https:`) as their audience. */
export function gcpProvider(setup: GcpSetup): string {
  const { pool, provider } = gcpNames()
  return `//iam.googleapis.com/projects/${or(setup.projectNumber, "<PROJECT_NUMBER>")}/locations/global/workloadIdentityPools/${pool}/providers/${provider}`
}

/**
 * How the provider maps a token: `google.subject` is the subject's hash (`sub_hash`, 43 characters), as Google caps
 * it at 127 bytes and a long `owner/repo` would pass that; the account, project, Thread and role are attributes.
 */
export const GCP_ATTRIBUTE_MAPPING = "google.subject=assertion.sub_hash,attribute.account=assertion.account,attribute.project=assertion.project,attribute.thread=assertion.thread,attribute.role=assertion.role"

/**
 * Which tokens the provider takes: this account's (Mako's issuer is every account's, so the account is always named),
 * and only the projects named, when the connection is narrowed to some.
 */
export function gcpCondition(facts: SetupFacts): string {
  const account = `assertion.account=='${facts.account}'`
  return facts.projects?.length ? `${account} && assertion.project in [${facts.projects.map((project) => `'${project}'`).join(", ")}]` : account
}

/** gcloud commands: the pool, its OIDC provider for this account's tokens, and the service account Threads act as. */
export function gcpCommands(facts: SetupFacts, setup: GcpSetup): string {
  const { pool, provider } = gcpNames()
  const project = or(setup.projectId, "<PROJECT_ID>")
  const account = or(setup.serviceAccount, `${SETUP_NAMES.gcpServiceAccount}@${project}.iam.gserviceaccount.com`)
  const resource = gcpProvider(setup)
  return [
    `# Your project's number: gcloud projects describe ${project} --format='value(projectNumber)'`,
    "",
    "# 1. A workload identity pool for Mako, and its provider trusting Mako's issuer for your account's tokens.",
    `gcloud iam workload-identity-pools create ${pool} --project=${arg(project)} --location=global \\`,
    `  --display-name=${arg("Mako")}`,
    `gcloud iam workload-identity-pools providers create-oidc ${provider} --project=${arg(project)} --location=global \\`,
    `  --workload-identity-pool=${pool} \\`,
    `  --issuer-uri=${arg(facts.issuer)} \\`,
    `  --allowed-audiences=${arg(`https:${resource}`)} \\`,
    `  --attribute-mapping=${GCP_ATTRIBUTE_MAPPING} \\`,
    `  --attribute-condition=${arg(gcpCondition(facts))}`,
    "",
    "# 2. Let the pool act as the service account Threads use (give that account the roles they need).",
    `#    To narrow it to one project, use principalSet://…/${pool}/attribute.project/<owner>/<repo> instead.`,
    `gcloud iam service-accounts add-iam-policy-binding ${arg(account)} --project=${arg(project)} \\`,
    "  --role=roles/iam.workloadIdentityUser \\",
    `  --member=${arg(`principalSet://iam.googleapis.com/projects/${or(setup.projectNumber, "<PROJECT_NUMBER>")}/locations/global/workloadIdentityPools/${pool}/*`)}`,
    "",
  ].join("\n")
}

/* ------------------------------------------------------------------ */
/* Azure                                                               */
/* ------------------------------------------------------------------ */

export interface AzureSetup {
  /** The app registration's client ID; a placeholder until typed. */
  clientId?: string
  subscriptionId?: string
}

/**
 * The federated credentials Entra matches: the issuer, a subject exactly, and the token exchange's audience. The
 * account's one, or one a project named (an app keeps at most 20).
 */
export function azureCredentials(facts: SetupFacts): AzureCredential[] {
  return facts.subjects.map((subject, index) => {
    const project = facts.projects?.[index]
    return {
      name: project ? setupName(project, 120) : "mako-cloud-access",
      issuer: facts.issuer,
      subject,
      audiences: [AZURE_AUDIENCE],
      description: project ? `Mako cloud Threads of ${project}` : "Mako cloud Threads of your account",
    }
  })
}

/** One credential as `az ad app federated-credential create` takes it. */
export function azureCredential(facts: SetupFacts, index = 0): string {
  return JSON.stringify(azureCredentials(facts)[index], null, 2)
}

/** az commands: an app registration and its service principal, the federated credentials, and a role to grant. */
export function azureCommands(facts: SetupFacts, setup: AzureSetup): string {
  const client = or(setup.clientId, "<CLIENT_ID>")
  const credentials = azureCredentials(facts)
  return [
    "# 1. An app registration Threads sign in as (skip with an app of your own); note its appId.",
    `az ad app create --display-name ${arg(SETUP_NAMES.azureApp)} --query appId --output tsv`,
    `az ad sp create --id ${client}`,
    "",
    credentials.length === 1 && !facts.projects?.length
      ? "# 2. Trust Mako's tokens for your account. Azure matches the subject exactly: every Thread's token names the account."
      : "# 2. Trust Mako's tokens for each project. Azure matches the subject exactly, so it's one credential per project.",
    ...credentials.flatMap((credential, index) => {
      const file = credentials.length === 1 ? "mako-federated-credential.json" : `mako-federated-credential-${index + 1}.json`
      return [`cat > ${file} <<'JSON'`, JSON.stringify(credential, null, 2), "JSON", `az ad app federated-credential create --id ${client} --parameters ${file}`]
    }),
    "",
    "# 3. Give it the roles Threads need, for example:",
    `# az role assignment create --assignee ${client} --role Reader --scope /subscriptions/${or(setup.subscriptionId, "<SUBSCRIPTION_ID>")}`,
    "",
  ].join("\n")
}

/* ------------------------------------------------------------------ */
/* Vault                                                               */
/* ------------------------------------------------------------------ */

export interface VaultSetup {
  mount?: string
  role?: string
  namespace?: string
  audience?: string
}

/** The mount Settings suggests: one of its own, so another JWT login on the same Vault is left as it is. */
export const VAULT_MOUNT = "mako"

/** vault commands: a JWT auth method trusting Mako's issuer, and a role bound to this account's Threads. */
export function vaultCommands(facts: SetupFacts, setup: VaultSetup): string {
  const mount = or(setup.mount, VAULT_MOUNT)
  const role = or(setup.role, SETUP_NAMES.vaultRole)
  const namespace = setup.namespace?.trim() ? ` -namespace=${arg(setup.namespace.trim())}` : ""
  const policy = JSON.stringify({
    role_type: "jwt",
    user_claim: "sub",
    bound_audiences: [or(setup.audience, VAULT_AUDIENCE)],
    bound_claims_type: "glob",
    bound_claims: { sub: oneOrMany(facts.subjects) },
    token_policies: ["<YOUR_POLICY>"],
    token_ttl: `${CLOUD_TOKEN_MINUTES}m`,
    token_max_ttl: "1h",
  }, null, 2)
  return [
    "# 1. A JWT auth method that trusts Mako's issuer (once per Vault; an enabled one is kept).",
    `vault auth enable${namespace} -path=${arg(mount)} jwt 2>/dev/null || true`,
    `vault write${namespace} auth/${mount}/config oidc_discovery_url=${arg(facts.issuer)} bound_issuer=${arg(facts.issuer)}`,
    "",
    `# 2. The role ${facts.projects?.length ? `Threads of ${facts.projects.join(", ")}` : "your account's Threads"} log in as; name the policies they need.`,
    `vault write${namespace} auth/${mount}/role/${arg(role)} - <<'JSON'`,
    policy,
    "JSON",
    "",
  ].join("\n")
}

/* ------------------------------------------------------------------ */
/* Other OIDC                                                          */
/* ------------------------------------------------------------------ */

/** What any service that trusts an OIDC issuer needs, one fact a line. */
export function oidcFacts(facts: SetupFacts, audience?: string): Array<{ name: string; value: string }> {
  const urls = issuerUrls(facts.issuer)
  return [
    { name: "Issuer", value: facts.issuer },
    { name: "JWKS", value: urls.jwks },
    { name: "Discovery", value: urls.discovery },
    { name: "Audience", value: or(audience, "<AUDIENCE>") },
    ...facts.subjects.map((subject) => ({ name: facts.subjects.length > 1 ? "Subjects like" : "Subject like", value: subject })),
  ]
}
