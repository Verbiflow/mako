import { localWords } from "@mako/protocol/computer-words"
import {
  MODEL_CONNECTION_PROVIDERS,
  type ModelConnectionCheck,
  type ModelConnectionKind,
  type ModelConnectionProvider,
  type ModelConnectionTest,
  type ModelConnectionView,
} from "@mako/host/contracts/model-connections"

/**
 * What Gateways and local models and Add a connection say (`model-connection-list.tsx`, `add-connection.tsx`): the
 * dialog's groups and search, each row's word on its state, a kept row's line, a test's answer, and the form's button.
 * Apart from the components, so `test-model-connection-rows.tsx` checks them without a window.
 */

const CONNECTION_GROUPS: ReadonlyArray<{ kind: ModelConnectionKind; title: string; note: string }> = [
  { kind: "subscription", title: "Subscriptions", note: "Sign in with the plan you already pay for." },
  { kind: "gateway", title: "Gateways", note: "Use an API key to choose which models to add." },
  { kind: "local", title: "Local", note: localWords("Models running on this Mac, which your agents reach on localhost.") },
  { kind: "custom", title: "Custom endpoint", note: "A base URL and a key." },
]

/** The dialog's groups for a search, in their order, each with the providers it finds; a group with none is left out. */
export function connectionGroups(query: string, providers: readonly ModelConnectionProvider[] = MODEL_CONNECTION_PROVIDERS) {
  const term = query.trim().toLowerCase()
  const shown = providers.filter((provider) => !term || `${provider.name} ${provider.description} ${provider.kind}`.toLowerCase().includes(term))
  return CONNECTION_GROUPS
    .map((group) => ({ ...group, rows: shown.filter((provider) => provider.kind === group.kind) }))
    .filter((group) => group.rows.length > 0)
}

/** What a provider's row in the dialog reads of its state, and the action a subscription's row offers. */
export function providerRowStatus(
  provider: Pick<ModelConnectionProvider, "kind">,
  reading: { signedIn: number; addable: boolean; connected: boolean; local?: { running: boolean; models: readonly unknown[] } }
) {
  if (provider.kind === "subscription")
    return {
      status: reading.signedIn ? (reading.signedIn === 1 ? "Signed in" : `${reading.signedIn} accounts`) : undefined,
      action: reading.addable ? (reading.signedIn ? "Add another" : "Sign in") : undefined,
    }
  const { local } = reading
  return {
    action: undefined,
    status: reading.connected
      ? "Connected"
      : local
        ? local.running ? `Running · ${local.models.length} ${local.models.length === 1 ? "model" : "models"}` : "Not running"
        : undefined,
  }
}

/** An endpoint's host, as a row names it. */
function endpointHost(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

/** A kept connection's line: what it serves each harness that takes it, or Off, then where it is. */
export function connectionLine(connection: Pick<ModelConnectionView, "enabled" | "serves" | "baseUrl">, label: (harness: string) => string): string {
  const serving = !connection.enabled ? "Off" : connection.serves.length
    ? connection.serves.map((serve) => `Serves ${label(serve.harness)}: ${serve.models} ${serve.models === 1 ? "model" : "models"}`).join(" · ")
    : "No agents using this connection"
  return `${serving} · ${endpointHost(connection.baseUrl)}`
}

/** What a row's last test found, or why it didn't finish. */
export function connectionTestWords(test: { result: ModelConnectionTest } | { error: string }): string {
  if ("error" in test) return test.error
  const { listed, missing } = test.result
  if (!missing.length) return `Reachable: it lists ${listed} models, every one you kept among them.`
  return `Reachable: it lists ${listed} models. ${missing.length === 1 ? `${missing[0]} is` : `${missing.length} models you kept are`} no longer listed.`
}

/** The question Remove asks first: a key kept on this Mac goes with the connection. */
export function removeQuestion(connection: Pick<ModelConnectionView, "credential">): string {
  return connection.credential ? localWords("Remove this connection and its key from this Mac?") : "Remove this connection?"
}

/**
 * The form's one button: Check access until a check lists the models, then Add the ones kept. Held while it works,
 * until a key that's needed is typed and a URL that's asked for is filled in, and while nothing is kept.
 */
export function connectionSubmit(form: {
  checking: boolean
  adding: boolean
  check: ModelConnectionCheck | null
  kept: number
  needsKey: boolean
  hasKey: boolean
  editableUrl: boolean
  baseUrl: string
}) {
  const working = form.checking || form.adding
  const disabled = working || (form.check ? form.kept === 0 : (form.needsKey && !form.hasKey) || (form.editableUrl && !form.baseUrl.trim()))
  const label = form.checking
    ? "Checking access…"
    : form.adding
      ? "Adding…"
      : form.check
        ? `Add ${form.kept === 1 ? "1 model" : `${form.kept} models`}`
        : "Check access"
  return { label, disabled }
}

/** The checklist's count and its one button: Keep none when every model shown is kept, else Keep all. */
export function keptWords(check: ModelConnectionCheck, kept: ReadonlySet<string>, shownIds: readonly string[], filtered: boolean) {
  const all = shownIds.every((id) => kept.has(id))
  return {
    count: check.models.length ? `Keeps ${kept.size} of ${check.models.length} models` : "No models",
    toggle: shownIds.length ? `${all ? "Keep none" : "Keep all"}${filtered ? " shown" : ""}` : undefined,
  }
}

/** What Keep all or Keep none leaves kept: every model shown added, or every one taken away. */
export function keepAllStep(kept: ReadonlySet<string>, shownIds: readonly string[]): Set<string> {
  const all = shownIds.every((id) => kept.has(id))
  const next = new Set(kept)
  for (const id of shownIds) if (all) next.delete(id)
  else next.add(id)
  return next
}
