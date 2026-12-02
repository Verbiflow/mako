import { useState, type FormEvent, type ReactNode } from "react"
import { CircleAlertIcon } from "lucide-react"
import { toast } from "sonner"
import {
  AWS_ROLE_ARN,
  AZURE_ID,
  CLOUD_NAMES,
  CLOUD_TOKEN_MINUTES,
  CloudConnectionInputSchema,
  GCP_PROVIDER,
  type CloudConnection,
  type CloudConnectionInput,
  type CloudKind,
  type CloudScope,
} from "@mako/host/contracts/cloud-access"
import { Action, Check, Field, Segmented } from "@/components/ui/kit"
import { cn } from "@/lib/utils"
import {
  AWS_ACCOUNT_ID,
  awsCommands,
  awsRoleArn,
  awsTemplate,
  awsTrustPolicy,
  azureCommands,
  gcpCommands,
  gcpProvider,
  narrowingWords,
  oidcFacts,
  SETUP_NAMES,
  setupFacts,
  VAULT_MOUNT,
  vaultCommands,
  type SetupFacts,
} from "@/lib/cloud-access-setup"
import { narrowed, said } from "@/state/cloud-access"
import { useCloudAccessLayout } from "./cloud-access-layout"

/** A connection as a form builds it, before who may use it is added. */
type Unscoped = { [Kind in CloudConnectionInput["kind"]]: Omit<Extract<CloudConnectionInput, { kind: Kind }>, "scope"> }[CloudConnectionInput["kind"]]

type SetupProps = {
  kind: CloudKind
  issuer: string
  account: string
  /** The connection being changed; none for a new one. */
  connection: CloudConnection | undefined
  /** The person's projects, `owner/repo`, a connection may be narrowed to. */
  projects: readonly string[]
  apexes: readonly string[]
  save: (input: CloudConnectionInput) => Promise<CloudConnection>
  onCancel: () => void
  onSaved: (connection: CloudConnection) => void
}

/** The steps of one cloud's setup, from the facts of who may use it as chosen so far. */
type Steps = (facts: SetupFacts) => Array<{ title: string; body: ReactNode }>

/** Field rows: side by side at a desk, stacked under a finger. */
function useGrid(desk: string): string {
  return useCloudAccessLayout() === "touch" ? "grid grid-cols-1 gap-3" : cn("grid gap-3", desk)
}

/**
 * Connecting one cloud, or changing it, on one screen: what to run in the cloud (prefilled with the account's issuer
 * and subjects, filled in further as the person types and narrows it), the role or identity to use, and who may use
 * it. Save keeps it in the account; the row tests it at once.
 */
export function CloudSetup(props: SetupProps) {
  switch (props.kind) {
    case "aws": return <AwsSetupForm {...props} />
    case "gcp": return <GcpSetupForm {...props} />
    case "azure": return <AzureSetupForm {...props} />
    case "vault": return <VaultSetupForm {...props} />
    case "oidc": return <OidcSetupForm {...props} />
  }
}

/* ------------------------------------------------------------------ */
/* Each cloud                                                          */
/* ------------------------------------------------------------------ */

function AwsSetupForm(props: SetupProps) {
  const saved = props.connection?.kind === "aws" ? props.connection : undefined
  const parsed = saved ? /^arn:aws[\w-]*:iam::(\d{12}):role\/(?:.*\/)?([^/]+)$/.exec(saved.roleArn) : null
  const [accountId, setAccountId] = useState(parsed?.[1] ?? "")
  const [roleName, setRoleName] = useState(parsed?.[2] ?? SETUP_NAMES.awsRole)
  const [typedArn, setTypedArn] = useState<string | undefined>(saved?.roleArn)
  const [region, setRegion] = useState(saved?.region ?? "")
  const [view, setView] = useState<"cli" | "template" | "policy">("cli")
  const setup = { accountId: accountId.trim(), roleName: roleName.trim() }
  // The ARN the commands make, until the person types another.
  const roleArn = typedArn ?? awsRoleArn(setup) ?? ""
  const accountWrong = accountId.trim() !== "" && !AWS_ACCOUNT_ID.test(accountId.trim())
  const twoColumns = useGrid("grid-cols-2")
  const arnColumns = useGrid("grid-cols-[1fr_10rem]")
  return (
    <SetupFrame
      {...props}
      unscoped={{ kind: "aws", roleArn: roleArn.trim(), ...(region.trim() && { region: region.trim() }) }}
      steps={(facts) => [
        {
          title: "Trust Mako in your AWS account",
          body: (
            <>
              <div className={twoColumns}>
                <Labelled label="AWS account ID" problem={accountWrong ? "12 digits, as the console shows it" : undefined}>
                  <Field value={accountId} inputMode="numeric" placeholder="123456789012" aria-label="AWS account ID" aria-invalid={accountWrong || undefined} onChange={(event) => setAccountId(event.target.value)} className={cn("font-mono", accountWrong && "ring-1 ring-negative/60")} />
                </Labelled>
                <Labelled label="Role name">
                  <Field value={roleName} aria-label="Role name" spellCheck={false} onChange={(event) => setRoleName(event.target.value)} className="font-mono" />
                </Labelled>
              </div>
              <Segmented
                label="How to set it up"
                value={view}
                options={[{ value: "cli", label: "AWS CLI" }, { value: "template", label: "CloudFormation" }, { value: "policy", label: "Trust policy" }]}
                onChange={setView}
              />
              {view === "cli" ? (
                <Code text={awsCommands(facts, setup)} note={`Run these with a profile that can manage IAM. The provider is made once per AWS account; the role prints its ARN. Then attach the permissions Threads need. ${narrowingWords(facts)}`} />
              ) : view === "template" ? (
                <Code text={awsTemplate(facts, setup)} file="mako-cloud-access.yaml" note="Create a stack with it in the CloudFormation console, or with aws cloudformation deploy and CAPABILITY_NAMED_IAM. Set CreateProvider to false where the account already trusts Mako. Add the role’s permissions where the template says." />
              ) : (
                <Code text={awsTrustPolicy(facts, setup)} note={`For a role you make yourself: paste it as the role’s trust relationship. The account needs Mako’s OIDC provider, as the AWS CLI commands make it. ${narrowingWords(facts)}`} />
              )}
            </>
          ),
        },
        {
          title: "The role Threads sign in as",
          body: (
            <>
              <div className={arnColumns}>
                <Labelled label="Role ARN" problem={roleArn.trim() && !AWS_ROLE_ARN.test(roleArn.trim()) ? "An IAM role’s ARN: arn:aws:iam::<account>:role/<name>" : undefined}>
                  <Field value={roleArn} placeholder="arn:aws:iam::123456789012:role/mako-cloud-access" aria-label="Role ARN" spellCheck={false} onChange={(event) => setTypedArn(event.target.value)} className="font-mono" />
                </Labelled>
                <Labelled label="Region (optional)">
                  <Field value={region} placeholder="us-west-2" aria-label="Region" spellCheck={false} onChange={(event) => setRegion(event.target.value)} className="font-mono" />
                </Labelled>
              </div>
              <p className="text-label text-faint">Threads get {CLOUD_TOKEN_MINUTES}-minute credentials for this role. No keys are stored.</p>
            </>
          ),
        },
      ]}
    />
  )
}

function GcpSetupForm(props: SetupProps) {
  const saved = props.connection?.kind === "gcp" ? props.connection : undefined
  const [projectId, setProjectId] = useState(saved?.projectId ?? "")
  const [projectNumber, setProjectNumber] = useState(saved ? (/projects\/(\d+)\//.exec(saved.provider)?.[1] ?? "") : "")
  const [serviceAccount, setServiceAccount] = useState(saved?.serviceAccount ?? "")
  const [typedProvider, setTypedProvider] = useState<string | undefined>(saved?.provider)
  const setup = { projectId: projectId.trim(), projectNumber: projectNumber.trim(), serviceAccount: serviceAccount.trim() }
  const numberWrong = projectNumber.trim() !== "" && !/^\d+$/.test(projectNumber.trim())
  const provider = typedProvider ?? (setup.projectNumber && !numberWrong ? gcpProvider(setup) : "")
  const threeColumns = useGrid("grid-cols-3")
  return (
    <SetupFrame
      {...props}
      unscoped={{ kind: "gcp", provider: provider.trim(), ...(setup.serviceAccount && { serviceAccount: setup.serviceAccount }), ...(setup.projectId && { projectId: setup.projectId }) }}
      steps={(facts) => [
        {
          title: "Trust Mako in Google Cloud",
          body: (
            <>
              <div className={threeColumns}>
                <Labelled label="Project ID">
                  <Field value={projectId} placeholder="acme-prod" aria-label="Project ID" spellCheck={false} onChange={(event) => setProjectId(event.target.value)} className="font-mono" />
                </Labelled>
                <Labelled label="Project number" problem={numberWrong ? "Digits only" : undefined}>
                  <Field value={projectNumber} inputMode="numeric" placeholder="123456789012" aria-label="Project number" onChange={(event) => setProjectNumber(event.target.value)} className="font-mono" />
                </Labelled>
                <Labelled label="Service account">
                  <Field value={serviceAccount} placeholder="deploy@<project>.iam.gserviceaccount.com" aria-label="Service account" spellCheck={false} onChange={(event) => setServiceAccount(event.target.value)} className="font-mono" />
                </Labelled>
              </div>
              <Code text={gcpCommands(facts, setup)} note="Run these with gcloud signed in as an owner of the project. The provider takes only your account’s tokens. Google caps google.subject at 127 bytes, so it’s each token’s sub_hash; the project and Thread are attributes to narrow by. Give the service account the roles Threads need." />
            </>
          ),
        },
        {
          title: "The provider Threads sign in through",
          body: (
            <Labelled label="Provider" problem={provider.trim() && !GCP_PROVIDER.test(provider.trim()) ? "The provider’s full name: //iam.googleapis.com/projects/<number>/locations/global/workloadIdentityPools/<pool>/providers/<provider>" : undefined}>
              <Field value={provider} placeholder="//iam.googleapis.com/projects/…/providers/mako" aria-label="Provider" spellCheck={false} onChange={(event) => setTypedProvider(event.target.value)} className="font-mono" />
            </Labelled>
          ),
        },
      ]}
    />
  )
}

function AzureSetupForm(props: SetupProps) {
  const saved = props.connection?.kind === "azure" ? props.connection : undefined
  const [tenantId, setTenantId] = useState(saved?.tenantId ?? "")
  const [clientId, setClientId] = useState(saved?.clientId ?? "")
  const [subscriptionId, setSubscriptionId] = useState(saved?.subscriptionId ?? "")
  const wrong = (value: string) => value.trim() !== "" && !AZURE_ID.test(value.trim())
  const threeColumns = useGrid("grid-cols-3")
  return (
    <SetupFrame
      {...props}
      unscoped={{ kind: "azure", tenantId: tenantId.trim(), clientId: clientId.trim(), ...(subscriptionId.trim() && { subscriptionId: subscriptionId.trim() }) }}
      steps={(facts) => [
        {
          title: "Trust Mako in Microsoft Entra",
          body: (
            <Code
              text={azureCommands(facts, { clientId: clientId.trim(), subscriptionId: subscriptionId.trim() })}
              note={facts.projects?.length
                ? `Azure matches the subject exactly, so each project named needs a credential of its own: ${facts.subjects.join(", ")}. The commands fill in as you paste the IDs below.`
                : `Azure matches the subject exactly: every Thread’s token for this connection names your account, ${facts.subjects[0]}, so one credential is enough. The commands fill in as you paste the IDs below.`}
            />
          ),
        },
        {
          title: "The app Threads sign in as",
          body: (
            <div className={threeColumns}>
              <Labelled label="Tenant ID" problem={wrong(tenantId) ? "A tenant ID is a GUID" : undefined}>
                <Field value={tenantId} placeholder="00000000-0000-0000-0000-000000000000" aria-label="Tenant ID" spellCheck={false} onChange={(event) => setTenantId(event.target.value)} className="font-mono" />
              </Labelled>
              <Labelled label="Client ID" problem={wrong(clientId) ? "The app’s client ID is a GUID" : undefined}>
                <Field value={clientId} placeholder="00000000-0000-0000-0000-000000000000" aria-label="Client ID" spellCheck={false} onChange={(event) => setClientId(event.target.value)} className="font-mono" />
              </Labelled>
              <Labelled label="Subscription (optional)" problem={wrong(subscriptionId) ? "A subscription ID is a GUID" : undefined}>
                <Field value={subscriptionId} placeholder="00000000-0000-0000-0000-000000000000" aria-label="Subscription ID" spellCheck={false} onChange={(event) => setSubscriptionId(event.target.value)} className="font-mono" />
              </Labelled>
            </div>
          ),
        },
      ]}
    />
  )
}

function VaultSetupForm(props: SetupProps) {
  const saved = props.connection?.kind === "vault" ? props.connection : undefined
  const [address, setAddress] = useState(saved?.address ?? "")
  const [namespace, setNamespace] = useState(saved?.namespace ?? "")
  const [mount, setMount] = useState(saved?.mount ?? VAULT_MOUNT)
  const [role, setRole] = useState(saved?.role ?? SETUP_NAMES.vaultRole)
  const setup = { mount: mount.trim(), role: role.trim(), namespace: namespace.trim(), ...(saved?.audience && { audience: saved.audience }) }
  const addressWrong = address.trim() !== "" && !/^https:\/\/[^\s/]+/.test(address.trim())
  const addressColumns = useGrid("grid-cols-[1fr_12rem]")
  const twoColumns = useGrid("grid-cols-2")
  return (
    <SetupFrame
      {...props}
      unscoped={{
        kind: "vault",
        address: address.trim(),
        role: setup.role,
        ...(setup.mount && { mount: setup.mount }),
        ...(setup.namespace && { namespace: setup.namespace }),
        ...(saved?.audience && { audience: saved.audience }),
      }}
      steps={(facts) => [
        {
          title: "Your Vault",
          body: (
            <div className={addressColumns}>
              <Labelled label="Address" problem={addressWrong ? "Vault’s https address" : undefined}>
                <Field value={address} placeholder="https://vault.acme.example:8200" aria-label="Vault address" spellCheck={false} onChange={(event) => setAddress(event.target.value)} className="font-mono" />
              </Labelled>
              <Labelled label="Namespace (optional)">
                <Field value={namespace} placeholder="admin" aria-label="Namespace" spellCheck={false} onChange={(event) => setNamespace(event.target.value)} className="font-mono" />
              </Labelled>
            </div>
          ),
        },
        {
          title: "Trust Mako in Vault",
          body: (
            <>
              <div className={twoColumns}>
                <Labelled label="Auth mount">
                  <Field value={mount} aria-label="Auth mount" spellCheck={false} onChange={(event) => setMount(event.target.value)} className="font-mono" />
                </Labelled>
                <Labelled label="Role">
                  <Field value={role} aria-label="Vault role" spellCheck={false} onChange={(event) => setRole(event.target.value)} className="font-mono" />
                </Labelled>
              </div>
              <Code text={vaultCommands(facts, setup)} note="Run these with a token that can manage auth methods, and name the policies Threads need. A mount of its own leaves your other JWT logins as they are." />
            </>
          ),
        },
      ]}
    />
  )
}

function OidcSetupForm(props: SetupProps) {
  const saved = props.connection?.kind === "oidc" ? props.connection : undefined
  const [audience, setAudience] = useState(saved?.audience ?? "")
  return (
    <SetupFrame
      {...props}
      unscoped={{ kind: "oidc", audience: audience.trim() }}
      steps={(facts) => [
        {
          title: "Trust Mako’s issuer in your service",
          body: (
            <>
              <dl className="grid grid-cols-[max-content_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 bg-raised/60 px-3 py-2 text-label">
                {oidcFacts(facts, audience).map((fact) => (
                  <div key={fact.name} className="contents">
                    <dt className="text-muted-foreground">{fact.name}</dt>
                    <dd className="min-w-0 truncate font-mono text-foreground" title={fact.value}>{fact.value}</dd>
                    <Action size="xs" className="text-faint" aria-label={`Copy ${fact.name}`} onClick={() => copy(fact.value, `${fact.name} copied`)}>Copy</Action>
                  </div>
                ))}
              </dl>
              <p className="text-label leading-relaxed text-faint">Threads find the token in the file $MAKO_OIDC_TOKEN_FILE names. It lives {CLOUD_TOKEN_MINUTES} minutes and is renewed before it lapses.</p>
            </>
          ),
        },
        {
          title: "The audience it expects",
          body: (
            <Labelled label="Audience">
              <Field value={audience} placeholder="https://deploy.acme.example" aria-label="Audience" spellCheck={false} onChange={(event) => setAudience(event.target.value)} className="font-mono" />
            </Labelled>
          ),
        },
      ]}
    />
  )
}

/* ------------------------------------------------------------------ */
/* Pieces                                                              */
/* ------------------------------------------------------------------ */

/** The steps, who may use it, and Save: what every cloud's setup shares. */
function SetupFrame({ kind, issuer, account, connection, projects, apexes, save, onCancel, onSaved, unscoped, steps }: SetupProps & { unscoped: Unscoped; steps: Steps }) {
  const [scope, setScope] = useState<CloudScope>(connection?.scope ?? {})
  const [narrowing, setNarrowing] = useState(connection ? narrowed(connection.scope) : false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const chosen: CloudScope = narrowing ? scope : {}
  const facts = setupFacts(issuer, account, kind, chosen)
  const input = CloudConnectionInputSchema.safeParse({ ...unscoped, scope: chosen })
  // Narrowed to nothing would be everyone's: one project or Apex at least.
  const ready = input.success && !(narrowing && !narrowed(scope))
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!ready || !input.success || busy) return
    setBusy(true)
    setError(undefined)
    void save(input.data).then(onSaved, (failure: Error) => setError(said(failure))).finally(() => setBusy(false))
  }
  const all = [...steps(facts), { title: "Who may use it", body: <ScopePicker narrowing={narrowing} scope={scope} projects={projects} apexes={apexes} onNarrowing={setNarrowing} onChange={setScope} /> }]
  return (
    <form onSubmit={submit} className="flex flex-col gap-5 py-1" data-cloud-setup={kind}>
      <ol className="flex flex-col gap-5">
        {all.map((step, index) => (
          <li key={step.title} className="flex gap-3">
            <span aria-hidden className="flex size-5 shrink-0 items-center justify-center bg-raised text-label font-medium text-muted-foreground">{index + 1}</span>
            <div className="flex min-w-0 flex-1 flex-col gap-2.5">
              <p className="text-ui font-medium leading-5">{step.title}</p>
              {step.body}
            </div>
          </li>
        ))}
      </ol>
      {error ? (
        <p role="alert" className="flex items-start gap-1.5 text-label text-negative">
          <CircleAlertIcon className="mt-px size-3.5 shrink-0" />
          {error}
        </p>
      ) : null}
      <div className="flex items-center justify-end gap-2">
        <Action size="sm" disabled={busy} onClick={onCancel}>Cancel</Action>
        <Action size="sm" tone="solid" type="submit" disabled={!ready || busy}>
          {busy ? "Saving…" : connection ? `Save ${CLOUD_NAMES[kind]}` : `Connect ${CLOUD_NAMES[kind]}`}
        </Action>
      </div>
    </form>
  )
}

/** Everyone in the account, or only some projects and Apexes (and their Fins). */
function ScopePicker({ narrowing, scope, projects, apexes, onNarrowing, onChange }: {
  narrowing: boolean
  scope: CloudScope
  projects: readonly string[]
  apexes: readonly string[]
  onNarrowing: (narrowing: boolean) => void
  onChange: (scope: CloudScope) => void
}) {
  const chosenProjects = scope.projects ?? []
  const chosenApexes = scope.apexes ?? []
  const projectNames = [...new Set([...projects, ...chosenProjects])].sort((a, b) => a.localeCompare(b))
  const apexNames = [...new Set([...apexes, ...chosenApexes])].sort((a, b) => a.localeCompare(b))
  const toggled = (list: readonly string[], name: string) => (list.includes(name) ? list.filter((each) => each !== name) : [...list, name])
  const set = (next: { projects: readonly string[]; apexes: readonly string[] }) => {
    const scope: CloudScope = {}
    if (next.projects.length) scope.projects = [...next.projects]
    if (next.apexes.length) scope.apexes = [...next.apexes]
    onChange(scope)
  }
  return (
    <>
      <Segmented
        label="Who may use it"
        value={narrowing ? "some" : "everyone"}
        options={[{ value: "everyone", label: "Everyone in the account" }, { value: "some", label: "Only some projects or Apexes" }]}
        onChange={(value) => onNarrowing(value === "some")}
      />
      {narrowing ? (
        <div className="flex flex-col gap-3" data-cloud-scope-narrowing>
          <Choices
            title="Projects"
            empty="No projects on GitHub yet. Start a Thread in one, and it can be chosen here."
            names={projectNames}
            chosen={chosenProjects}
            mono
            onToggle={(name) => set({ projects: toggled(chosenProjects, name), apexes: chosenApexes })}
          />
          <Choices
            title="Apexes"
            empty="No Apexes yet. Start one, and it can be chosen here."
            names={apexNames}
            chosen={chosenApexes}
            onToggle={(name) => set({ projects: chosenProjects, apexes: toggled(chosenApexes, name) })}
          />
          <p className="text-label leading-relaxed text-faint">
            {narrowed(scope)
              ? "Threads in the projects chosen, and the Apexes chosen with the Fins they start; both, when both are chosen. Other Threads get no credentials for it."
              : "Choose a project or an Apex at least."}
          </p>
        </div>
      ) : (
        <p className="text-label leading-relaxed text-faint">Every cloud Thread, Apex and Fin in your account, in any project. A connection narrowed to a project is used there instead.</p>
      )}
    </>
  )
}

function Choices({ title, empty, names, chosen, mono, onToggle }: { title: string; empty: string; names: readonly string[]; chosen: readonly string[]; mono?: boolean; onToggle: (name: string) => void }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-label text-muted-foreground">{title}</span>
      {names.length ? (
        names.map((name) => (
          <label key={name} className={cn("flex items-center gap-2 text-ui", mono && "font-mono")}>
            <Check label={name} checked={chosen.includes(name)} onChange={() => onToggle(name)} />
            <span className="min-w-0 truncate">{name}</span>
          </label>
        ))
      ) : (
        <p className="text-label text-faint">{empty}</p>
      )}
    </div>
  )
}

function Labelled({ label, problem, children }: { label: string; problem?: string; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1">
      <span className="text-label text-muted-foreground">{label}</span>
      {children}
      {problem ? <span className="text-label text-negative">{problem}</span> : null}
    </label>
  )
}

const copy = (text: string, said: string) =>
  void navigator.clipboard.writeText(text).then(() => toast(said), () => toast.error("That wasn’t copied"))

/** Text to paste somewhere else, with Copy, and Download for a file. */
function Code({ text, note, file }: { text: string; note?: string; file?: string }) {
  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: "application/yaml" }))
    const anchor = Object.assign(document.createElement("a"), { href: url, download: file })
    anchor.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return (
    <div className="flex flex-col gap-1.5">
      <div className="relative bg-raised">
        <pre data-cloud-code className="max-h-72 overflow-auto px-3 pt-8 pb-2.5 font-mono text-label leading-relaxed whitespace-pre text-foreground">{text}</pre>
        <span className="absolute top-1 right-1 flex items-center gap-0.5 bg-raised">
          {file ? <Action size="xs" className="text-muted-foreground" onClick={download}>Download</Action> : null}
          <Action size="xs" className="text-muted-foreground" onClick={() => copy(text, "Copied")}>Copy</Action>
        </span>
      </div>
      {note ? <p className="text-label leading-relaxed text-faint">{note}</p> : null}
    </div>
  )
}
