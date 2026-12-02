import assert from "node:assert/strict"
import { parse } from "yaml"
import { z } from "zod"
import { CloudTargetInputSchema } from "@mako/host/contracts/cloud-access"
import {
  awsCommands,
  awsProviderArn,
  awsRoleArn,
  awsTemplate,
  awsTrustPolicy,
  azureCommands,
  azureCredential,
  gcpCommands,
  gcpNames,
  gcpProvider,
  issuerHost,
  oidcFacts,
  setupName,
  vaultCommands,
} from "@/lib/cloud-access-setup"

// What Settings › Cloud access hands the person to paste into each cloud (`src/lib/cloud-access-setup.ts`), from a
// fake issuer and project: each trust names Mako's issuer, the audience that cloud's tokens carry, and this project's
// subject (Azure's exactly, the others' Threads as a pattern), and what's untyped stays a placeholder.
//
//   npx tsx --tsconfig tsconfig.app.json scripts/test-cloud-access-setup.ts

const issuer = "https://api.example.test/oidc"
const project = {
  project: "acme/web",
  subjects: { thread: "account/acct_123/project/acme/web/thread/*", project: "account/acct_123/project/acme/web" },
}
const facts = { issuer, project }

assert.equal(issuerHost(issuer), "api.example.test/oidc")
assert.equal(issuerHost(`${issuer}/`), "api.example.test/oidc", "a trailing slash isn't part of IAM's name")
assert.equal(setupName("acme/web"), "mako-acme-web")
assert.equal(setupName("Acme.Corp/Web_App"), "mako-acme-corp-web-app")
assert.ok(setupName(`acme/${"x".repeat(80)}`, 32).length <= 32)
assert.doesNotMatch(setupName(`acme/${"x".repeat(26)}-y`, 32), /-$/, "a cut name ends on a letter")

// AWS: the trust policy, the CLI commands and the template say the same trust.
assert.equal(awsProviderArn(issuer), "arn:aws:iam::<AWS_ACCOUNT_ID>:oidc-provider/api.example.test/oidc")
assert.deepEqual(JSON.parse(awsTrustPolicy(facts, { accountId: "123456789012" })), {
  Version: "2012-10-17",
  Statement: [{
    Effect: "Allow",
    Principal: { Federated: "arn:aws:iam::123456789012:oidc-provider/api.example.test/oidc" },
    Action: "sts:AssumeRoleWithWebIdentity",
    Condition: {
      StringEquals: { "api.example.test/oidc:aud": "sts.amazonaws.com" },
      StringLike: { "api.example.test/oidc:sub": "account/acct_123/project/acme/web/thread/*" },
    },
  }],
})
assert.equal(awsRoleArn(facts, {}), undefined, "no ARN to suggest before the account is typed")
assert.equal(awsRoleArn(facts, { accountId: "12345" }), undefined)
assert.equal(awsRoleArn(facts, { accountId: "123456789012" }), "arn:aws:iam::123456789012:role/mako-acme-web")
assert.ok(CloudTargetInputSchema.safeParse({ kind: "aws", roleArn: awsRoleArn(facts, { accountId: "123456789012", roleName: "ci-deploy" }), scope: { kind: "project" } }).success, "the suggested ARN is one the account takes")

const aws = awsCommands(facts, { accountId: "123456789012" })
assert.match(aws, /aws iam create-open-id-connect-provider --url https:\/\/api\.example\.test\/oidc --client-id-list sts\.amazonaws\.com/)
assert.match(aws, /aws iam get-open-id-connect-provider --open-id-connect-provider-arn arn:aws:iam::123456789012:oidc-provider\/api\.example\.test\/oidc >\/dev\/null 2>&1 \|\|/, "an existing provider is kept")
assert.match(aws, /aws iam create-role --role-name mako-acme-web /)
const heredoc = /cat > mako-trust-policy\.json <<'JSON'\n([\s\S]*?)\nJSON\n/.exec(aws)
assert.ok(heredoc, "the policy is written whole before the role uses it")
assert.equal(heredoc[1], awsTrustPolicy(facts, { accountId: "123456789012" }))
assert.match(awsCommands(facts, {}), /<AWS_ACCOUNT_ID>/, "an untyped account stays a placeholder")
assert.match(awsCommands(facts, { roleName: "ci deploy" }), /--role-name 'ci deploy'/, "a name with a space is quoted")

// The template parses as YAML; CloudFormation's own tags (!Ref, !If, !Sub, !GetAtt) read as the values they tag.
const Statement = z.object({ Principal: z.object({ Federated: z.array(z.string()) }), Action: z.string(), Condition: z.record(z.string(), z.record(z.string(), z.string())) })
const Template = z.object({
  Resources: z.object({
    MakoProvider: z.object({ Type: z.string(), Condition: z.string(), Properties: z.object({ Url: z.string(), ClientIdList: z.array(z.string()) }) }),
    MakoRole: z.object({ Type: z.string(), Properties: z.object({ RoleName: z.string(), MaxSessionDuration: z.number(), AssumeRolePolicyDocument: z.object({ Statement: z.array(Statement) }) }) }),
  }),
  Outputs: z.object({ RoleArn: z.object({ Value: z.string() }) }),
})
const template = Template.parse(parse(awsTemplate(facts, {}), { logLevel: "error" }))
assert.equal(template.Resources.MakoProvider.Type, "AWS::IAM::OIDCProvider")
assert.equal(template.Resources.MakoProvider.Condition, "MakeProvider")
assert.equal(template.Resources.MakoProvider.Properties.Url, issuer)
assert.deepEqual(template.Resources.MakoProvider.Properties.ClientIdList, ["sts.amazonaws.com"])
assert.equal(template.Resources.MakoRole.Type, "AWS::IAM::Role")
assert.equal(template.Resources.MakoRole.Properties.RoleName, "mako-acme-web")
const statement = template.Resources.MakoRole.Properties.AssumeRolePolicyDocument.Statement[0]!
assert.equal(statement.Action, "sts:AssumeRoleWithWebIdentity")
assert.deepEqual(statement.Condition, {
  StringEquals: { "api.example.test/oidc:aud": "sts.amazonaws.com" },
  StringLike: { "api.example.test/oidc:sub": "account/acct_123/project/acme/web/thread/*" },
})
assert.deepEqual(statement.Principal.Federated, ["MakeProvider", "MakoProvider", "arn:${AWS::Partition}:iam::${AWS::AccountId}:oidc-provider/api.example.test/oidc"], "the provider made here, or the account's own")
assert.equal(template.Outputs.RoleArn.Value, "MakoRole.Arn")

// Google Cloud: a pool for the project, its provider's audience the one tokens carry, and the service account binding.
assert.deepEqual(gcpNames(facts), { pool: "mako-acme-web", provider: "mako" })
const provider = gcpProvider(facts, { projectNumber: "555000111" })
assert.equal(provider, "//iam.googleapis.com/projects/555000111/locations/global/workloadIdentityPools/mako-acme-web/providers/mako")
assert.ok(CloudTargetInputSchema.safeParse({ kind: "gcp", provider, scope: { kind: "project" } }).success, "the provider is one the account takes")
const gcpProject = "acme-prod"
const gcp = gcpCommands(facts, { projectId: gcpProject, projectNumber: "555000111", serviceAccount: `deploy@${gcpProject}.iam.gserviceaccount.com` })
assert.match(gcp, /gcloud iam workload-identity-pools create mako-acme-web --project=acme-prod --location=global/)
assert.match(gcp, /--issuer-uri=https:\/\/api\.example\.test\/oidc/)
assert.match(gcp, /--allowed-audiences=https:\/\/iam\.googleapis\.com\/projects\/555000111\/locations\/global\/workloadIdentityPools\/mako-acme-web\/providers\/mako /)
assert.match(gcp, /--attribute-mapping=google\.subject=assertion\.sub,attribute\.project=assertion\.project,attribute\.thread=assertion\.thread/)
assert.match(gcp, /--attribute-condition='assertion\.project=='\\''acme\/web'\\'''/, "the condition is quoted for the shell")
assert.match(gcp, /add-iam-policy-binding deploy@acme-prod\.iam\.gserviceaccount\.com --project=acme-prod/)
assert.match(gcp, /--member='principalSet:\/\/iam\.googleapis\.com\/projects\/555000111\/locations\/global\/workloadIdentityPools\/mako-acme-web\/\*'/)
assert.match(gcpCommands(facts, {}), /<PROJECT_ID>/)

// Azure: the project's subject exactly, the token exchange's audience.
assert.deepEqual(JSON.parse(azureCredential(facts)), {
  name: "mako-acme-web",
  issuer,
  subject: "account/acct_123/project/acme/web",
  audiences: ["api://AzureADTokenExchange"],
  description: "Mako cloud Threads of acme/web",
})
const azure = azureCommands(facts, { clientId: "11111111-2222-3333-4444-555555555555" })
assert.match(azure, /az ad app federated-credential create --id 11111111-2222-3333-4444-555555555555 --parameters mako-federated-credential\.json/)
assert.match(azure, /az ad sp create --id 11111111-2222-3333-4444-555555555555/)

// Vault: the issuer's discovery, and a role bound to the project's Threads by a glob on sub.
const vault = vaultCommands(facts, {})
assert.match(vault, /vault auth enable -path=mako jwt/)
assert.match(vault, /vault write auth\/mako\/config oidc_discovery_url=https:\/\/api\.example\.test\/oidc bound_issuer=https:\/\/api\.example\.test\/oidc/)
const role = /vault write auth\/mako\/role\/mako-acme-web - <<'JSON'\n([\s\S]*?)\nJSON/.exec(vault)
assert.ok(role)
assert.deepEqual(JSON.parse(role[1]!), {
  role_type: "jwt",
  user_claim: "sub",
  bound_audiences: ["vault"],
  bound_claims_type: "glob",
  bound_claims: { sub: "account/acct_123/project/acme/web/thread/*" },
  token_policies: ["<YOUR_POLICY>"],
  token_ttl: "15m",
  token_max_ttl: "1h",
})
assert.match(vaultCommands(facts, { mount: "jwt", namespace: "admin/team" }), /vault write -namespace=admin\/team auth\/jwt\/config /)

// Any other OIDC service: the facts, one a line.
assert.deepEqual(oidcFacts(facts, "https://deploy.example.test"), [
  { name: "Issuer", value: issuer },
  { name: "JWKS", value: "https://api.example.test/oidc/jwks" },
  { name: "Discovery", value: "https://api.example.test/oidc/.well-known/openid-configuration" },
  { name: "Audience", value: "https://deploy.example.test" },
  { name: "Subject", value: "account/acct_123/project/acme/web/thread/*" },
])

console.log("cloud access setup: AWS policy, commands and template, gcloud, az and vault commands, and the OIDC facts each name the issuer, audience and subject")
