import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { parse } from "yaml"
import { z } from "zod"
import { CloudConnectionInputSchema, CloudScopeSchema, cloudProjectOf } from "@mako/host/contracts/cloud-access"
import {
  awsCommands,
  awsProviderArn,
  awsRoleArn,
  awsTemplate,
  awsTrustPolicy,
  azureCommands,
  azureCredential,
  azureCredentials,
  GCP_ATTRIBUTE_MAPPING,
  gcpCommands,
  gcpCondition,
  gcpNames,
  gcpProvider,
  issuerHost,
  oidcFacts,
  setupFacts,
  setupName,
  subjectsFor,
  vaultCommands,
} from "@/lib/cloud-access-setup"
import { scopeWords } from "@/state/cloud-access"

// What Settings › Cloud access hands the person to paste into each cloud (`src/lib/cloud-access-setup.ts`), from a
// fake issuer and account: each trust names Mako's issuer, the audience that cloud's tokens carry, and the account's
// subjects (every Thread's by default, as a pattern; Azure's exactly), or the projects a connection is narrowed to,
// and what's untyped stays a placeholder.
//
//   npx tsx --tsconfig tsconfig.app.json scripts/test-cloud-access-setup.ts

const issuer = "https://api.example.test/oidc"
const account = "acct_123"
const facts = setupFacts(issuer, account, "aws", {})
const narrowedFacts = setupFacts(issuer, account, "aws", { projects: ["acme/web", "acme/api"] })

assert.equal(issuerHost(issuer), "api.example.test/oidc")
assert.equal(issuerHost(`${issuer}/`), "api.example.test/oidc", "a trailing slash isn't part of IAM's name")
assert.equal(setupName("acme/web"), "mako-acme-web")
assert.equal(setupName("Acme.Corp/Web_App"), "mako-acme-corp-web-app")
assert.ok(setupName(`acme/${"x".repeat(80)}`, 32).length <= 32)
assert.doesNotMatch(setupName(`acme/${"x".repeat(26)}-y`, 32), /-$/, "a cut name ends on a letter")
assert.equal(cloudProjectOf("https://github.com/Acme/Web.git"), "acme/web")

// The subjects a connection's trust matches: the whole account's by default, each project's when narrowed; Azure exactly.
assert.deepEqual(subjectsFor("aws", account, {}), ["account/acct_123/*"])
assert.deepEqual(subjectsFor("vault", account, { apexes: ["Release"] }), ["account/acct_123/*"], "an Apex is kept to by Mako, not by the trust")
assert.deepEqual(subjectsFor("aws", account, { projects: ["acme/web", "acme/api"] }), ["account/acct_123/project/acme/web/*", "account/acct_123/project/acme/api/*"])
assert.deepEqual(subjectsFor("azure", account, {}), ["account/acct_123"])
assert.deepEqual(subjectsFor("azure", account, { projects: ["acme/web"] }), ["account/acct_123/project/acme/web"])
assert.deepEqual(facts, { issuer, account, subjects: ["account/acct_123/*"] })
assert.deepEqual(narrowedFacts.projects, ["acme/web", "acme/api"])

// Scopes: the whole account's, or narrowed, held to their shapes.
assert.ok(CloudScopeSchema.safeParse({}).success)
assert.ok(CloudScopeSchema.safeParse({ projects: ["acme/web"], apexes: ["Release"] }).success)
for (const bad of [{ projects: [] }, { apexes: [] }, { projects: ["Acme/Web"] }, { projects: ["acme"] }, { kind: "project" }])
  assert.equal(CloudScopeSchema.safeParse(bad).success, false, JSON.stringify(bad))
assert.equal(scopeWords({}), "Every Thread, Apex and Fin")
assert.equal(scopeWords({ projects: ["acme/web", "acme/api"] }), "Only acme/web and acme/api")
assert.equal(scopeWords({ apexes: ["Release"] }), "Only Release, and its Fins")
assert.equal(scopeWords({ projects: ["acme/web"], apexes: ["Release", "Infra"] }), "Only Release and Infra, and their Fins, in acme/web")

// AWS: the trust policy, the CLI commands and the template say the same trust, the whole account's by default.
assert.equal(awsProviderArn(issuer), "arn:aws:iam::<AWS_ACCOUNT_ID>:oidc-provider/api.example.test/oidc")
const trust = (subjects: string | string[]) => ({
  Version: "2012-10-17",
  Statement: [{
    Effect: "Allow",
    Principal: { Federated: "arn:aws:iam::123456789012:oidc-provider/api.example.test/oidc" },
    Action: "sts:AssumeRoleWithWebIdentity",
    Condition: {
      StringEquals: { "api.example.test/oidc:aud": "sts.amazonaws.com" },
      StringLike: { "api.example.test/oidc:sub": subjects },
    },
  }],
})
assert.deepEqual(JSON.parse(awsTrustPolicy(facts, { accountId: "123456789012" })), trust("account/acct_123/*"))
assert.deepEqual(JSON.parse(awsTrustPolicy(narrowedFacts, { accountId: "123456789012" })), trust(["account/acct_123/project/acme/web/*", "account/acct_123/project/acme/api/*"]), "narrowed: each project's pattern")
assert.equal(awsRoleArn({}), undefined, "no ARN to suggest before the account is typed")
assert.equal(awsRoleArn({ accountId: "12345" }), undefined)
assert.equal(awsRoleArn({ accountId: "123456789012" }), "arn:aws:iam::123456789012:role/mako-cloud-access")
assert.ok(CloudConnectionInputSchema.safeParse({ kind: "aws", roleArn: awsRoleArn({ accountId: "123456789012", roleName: "ci-deploy" }), scope: {} }).success, "the suggested ARN is one the account takes")

const aws = awsCommands(facts, { accountId: "123456789012" })
assert.match(aws, /aws iam create-open-id-connect-provider --url https:\/\/api\.example\.test\/oidc --client-id-list sts\.amazonaws\.com/)
assert.match(aws, /aws iam get-open-id-connect-provider --open-id-connect-provider-arn arn:aws:iam::123456789012:oidc-provider\/api\.example\.test\/oidc >\/dev\/null 2>&1 \|\|/, "an existing provider is kept")
assert.match(aws, /aws iam create-role --role-name mako-cloud-access /)
assert.match(aws, /# 2\. The role your account's Threads sign in as\./)
const heredoc = /cat > mako-trust-policy\.json <<'JSON'\n([\s\S]*?)\nJSON\n/.exec(aws)
assert.ok(heredoc, "the policy is written whole before the role uses it")
assert.equal(heredoc[1], awsTrustPolicy(facts, { accountId: "123456789012" }))
assert.match(awsCommands(facts, {}), /<AWS_ACCOUNT_ID>/, "an untyped account stays a placeholder")
assert.match(awsCommands(facts, { roleName: "ci deploy" }), /--role-name 'ci deploy'/, "a name with a space is quoted")

// The template parses as YAML; CloudFormation's own tags (!Ref, !If, !Sub, !GetAtt) read as the values they tag.
const Statement = z.object({ Principal: z.object({ Federated: z.array(z.string()) }), Action: z.string(), Condition: z.record(z.string(), z.record(z.string(), z.union([z.string(), z.array(z.string())]))) })
const Template = z.object({
  Description: z.string(),
  Resources: z.object({
    MakoProvider: z.object({ Type: z.string(), Condition: z.string(), Properties: z.object({ Url: z.string(), ClientIdList: z.array(z.string()) }) }),
    MakoRole: z.object({ Type: z.string(), Properties: z.object({ RoleName: z.string(), MaxSessionDuration: z.number(), AssumeRolePolicyDocument: z.object({ Statement: z.array(Statement) }) }) }),
  }),
  Outputs: z.object({ RoleArn: z.object({ Value: z.string() }) }),
})
const template = Template.parse(parse(awsTemplate(facts, {}), { logLevel: "error" }))
assert.match(template.Description, /your Mako account's cloud Threads/)
assert.equal(template.Resources.MakoProvider.Type, "AWS::IAM::OIDCProvider")
assert.equal(template.Resources.MakoProvider.Condition, "MakeProvider")
assert.equal(template.Resources.MakoProvider.Properties.Url, issuer)
assert.deepEqual(template.Resources.MakoProvider.Properties.ClientIdList, ["sts.amazonaws.com"])
assert.equal(template.Resources.MakoRole.Type, "AWS::IAM::Role")
assert.equal(template.Resources.MakoRole.Properties.RoleName, "mako-cloud-access")
const statement = template.Resources.MakoRole.Properties.AssumeRolePolicyDocument.Statement[0]!
assert.equal(statement.Action, "sts:AssumeRoleWithWebIdentity")
assert.deepEqual(statement.Condition, {
  StringEquals: { "api.example.test/oidc:aud": "sts.amazonaws.com" },
  StringLike: { "api.example.test/oidc:sub": "account/acct_123/*" },
})
assert.deepEqual(statement.Principal.Federated, ["MakeProvider", "MakoProvider", "arn:${AWS::Partition}:iam::${AWS::AccountId}:oidc-provider/api.example.test/oidc"], "the provider made here, or the account's own")
assert.equal(template.Outputs.RoleArn.Value, "MakoRole.Arn")
const narrowedTemplate = Template.parse(parse(awsTemplate(narrowedFacts, {}), { logLevel: "error" }))
assert.deepEqual(narrowedTemplate.Resources.MakoRole.Properties.AssumeRolePolicyDocument.Statement[0]!.Condition.StringLike, { "api.example.test/oidc:sub": ["account/acct_123/project/acme/web/*", "account/acct_123/project/acme/api/*"] })

// Google Cloud: one pool for the account, its provider's audience the one tokens carry, the account always in the
// condition (the issuer is every Mako account's), and google.subject the subject's hash, never the subject.
const gcpFacts = setupFacts(issuer, account, "gcp", {})
assert.deepEqual(gcpNames(), { pool: "mako", provider: "mako" })
const provider = gcpProvider({ projectNumber: "555000111" })
assert.equal(provider, "//iam.googleapis.com/projects/555000111/locations/global/workloadIdentityPools/mako/providers/mako")
assert.ok(CloudConnectionInputSchema.safeParse({ kind: "gcp", provider, scope: {} }).success, "the provider is one the account takes")
const gcpProject = "acme-prod"
const gcp = gcpCommands(gcpFacts, { projectId: gcpProject, projectNumber: "555000111", serviceAccount: `deploy@${gcpProject}.iam.gserviceaccount.com` })
assert.match(gcp, /gcloud iam workload-identity-pools create mako --project=acme-prod --location=global/)
assert.match(gcp, /--issuer-uri=https:\/\/api\.example\.test\/oidc/)
assert.match(gcp, /--allowed-audiences=https:\/\/iam\.googleapis\.com\/projects\/555000111\/locations\/global\/workloadIdentityPools\/mako\/providers\/mako /)
assert.match(gcp, /--attribute-mapping=google\.subject=assertion\.sub_hash,attribute\.account=assertion\.account,attribute\.project=assertion\.project,attribute\.thread=assertion\.thread,attribute\.role=assertion\.role /)
assert.match(gcp, /--attribute-condition='assertion\.account=='\\''acct_123'\\'''/, "the condition names the account, quoted for the shell")
assert.match(gcp, /add-iam-policy-binding deploy@acme-prod\.iam\.gserviceaccount\.com --project=acme-prod/)
assert.match(gcp, /--member='principalSet:\/\/iam\.googleapis\.com\/projects\/555000111\/locations\/global\/workloadIdentityPools\/mako\/\*'/)
assert.match(gcpCommands(gcpFacts, {}), /<PROJECT_ID>/)
assert.match(gcpCommands(gcpFacts, {}), /mako-cloud-access@<PROJECT_ID>\.iam\.gserviceaccount\.com/)
assert.equal(gcpCondition(setupFacts(issuer, account, "gcp", { projects: ["acme/web", "acme/api"] })), "assertion.account=='acct_123' && assertion.project in ['acme/web', 'acme/api']")

// A very long owner/repo: the Thread's subject is past Google's 127 bytes; google.subject is its 43-character hash.
const longProject = `${"o".repeat(100)}/${"r".repeat(100)}`
const longSub = `account/3f1c2b4a-8d9e-4f00-a1b2-c3d4e5f60718/project/${longProject}/thread/t-7e8991e1a36e4bf8`
assert.ok(Buffer.byteLength(longSub) > 127, "the subject itself is past the cap")
const subHash = createHash("sha256").update(longSub).digest("base64url")
assert.equal(Buffer.byteLength(subHash), 43)
const mapping = Object.fromEntries(GCP_ATTRIBUTE_MAPPING.split(",").map((pair) => [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)]))
assert.equal(mapping["google.subject"], "assertion.sub_hash", "google.subject is the hash")
assert.ok(!Object.values(mapping).includes("assertion.sub"), "the subject itself is mapped nowhere: its parts are")
assert.deepEqual(Object.keys(mapping).filter((key) => key.startsWith("attribute.")), ["attribute.account", "attribute.project", "attribute.thread", "attribute.role"])
const longFacts = setupFacts(issuer, account, "gcp", { projects: [longProject] })
const longGcp = gcpCommands(longFacts, { projectId: gcpProject, projectNumber: "555000111" })
assert.ok(longGcp.includes(`assertion.project in ['\\''${longProject}'\\'']`), "a long project is matched as an attribute, uncut")
assert.ok(CloudScopeSchema.safeParse({ projects: [longProject] }).success)

// Azure: the account's subject exactly, the token exchange's audience; one credential a project when narrowed.
assert.deepEqual(JSON.parse(azureCredential(setupFacts(issuer, account, "azure", {}))), {
  name: "mako-cloud-access",
  issuer,
  subject: "account/acct_123",
  audiences: ["api://AzureADTokenExchange"],
  description: "Mako cloud Threads of your account",
})
const azureNarrowed = azureCredentials(setupFacts(issuer, account, "azure", { projects: ["acme/web", "acme/api"] }))
assert.deepEqual(azureNarrowed.map((each) => [each.name, each.subject]), [["mako-acme-web", "account/acct_123/project/acme/web"], ["mako-acme-api", "account/acct_123/project/acme/api"]])
const azure = azureCommands(setupFacts(issuer, account, "azure", {}), { clientId: "11111111-2222-3333-4444-555555555555" })
assert.match(azure, /az ad app create --display-name 'Mako cloud access'/)
assert.match(azure, /az ad app federated-credential create --id 11111111-2222-3333-4444-555555555555 --parameters mako-federated-credential\.json/)
assert.match(azure, /az ad sp create --id 11111111-2222-3333-4444-555555555555/)
const azureTwo = azureCommands(setupFacts(issuer, account, "azure", { projects: ["acme/web", "acme/api"] }), {})
assert.match(azureTwo, /--parameters mako-federated-credential-1\.json[\s\S]*--parameters mako-federated-credential-2\.json/, "a credential a project")

// Vault: the issuer's discovery, and a role bound to the account's Threads by a glob on sub.
const vault = vaultCommands(setupFacts(issuer, account, "vault", {}), {})
assert.match(vault, /vault auth enable -path=mako jwt/)
assert.match(vault, /vault write auth\/mako\/config oidc_discovery_url=https:\/\/api\.example\.test\/oidc bound_issuer=https:\/\/api\.example\.test\/oidc/)
const role = /vault write auth\/mako\/role\/mako - <<'JSON'\n([\s\S]*?)\nJSON/.exec(vault)
assert.ok(role)
assert.deepEqual(JSON.parse(role[1]!), {
  role_type: "jwt",
  user_claim: "sub",
  bound_audiences: ["vault"],
  bound_claims_type: "glob",
  bound_claims: { sub: "account/acct_123/*" },
  token_policies: ["<YOUR_POLICY>"],
  token_ttl: "15m",
  token_max_ttl: "1h",
})
const vaultNarrowed = /<<'JSON'\n([\s\S]*?)\nJSON/.exec(vaultCommands(setupFacts(issuer, account, "vault", { projects: ["acme/web", "acme/api"] }), {}))
assert.deepEqual(JSON.parse(vaultNarrowed![1]!).bound_claims, { sub: ["account/acct_123/project/acme/web/*", "account/acct_123/project/acme/api/*"] })
assert.match(vaultCommands(facts, { mount: "jwt", namespace: "admin/team" }), /vault write -namespace=admin\/team auth\/jwt\/config /)

// Any other OIDC service: the facts, one a line.
assert.deepEqual(oidcFacts(facts, "https://deploy.example.test"), [
  { name: "Issuer", value: issuer },
  { name: "JWKS", value: "https://api.example.test/oidc/jwks" },
  { name: "Discovery", value: "https://api.example.test/oidc/.well-known/openid-configuration" },
  { name: "Audience", value: "https://deploy.example.test" },
  { name: "Subject like", value: "account/acct_123/*" },
])

console.log("cloud access setup: AWS policy, commands and template, gcloud, az and vault commands, and the OIDC facts each name the issuer, audience and the account's subjects; Google's subject is a hash")
