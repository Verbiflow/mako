import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import type { Capability } from "@mako/host/contracts/harness-capabilities"
import type { ContractKey } from "@mako/host/harnesses/harness-contract"
import type { ProviderHost } from "@mako/host/harnesses/host"
import { decoderFor, FIXTURE_ROOT, readRecording, replayed } from "./native-decoding.ts"
import { recordedCatalog } from "./model-catalogs.ts"
import { InstructionsEvidence } from "./instructions-evidence.ts"
import { HARNESS_BUILDS } from "@mako/host/harnesses/harness-builds"

/**
 * What proves each entry of the harness contract (`HARNESS_CONTRACT`) for one harness, read from the repository: a
 * decode pair of the scenario, a recording that shows it, a live script or fixture of that harness, a verification
 * its declaration names. The checklist marks a cell `proven` or only `declared` from these, and the conformance suite
 * (`test-harness-definitions.ts`) holds the entries in `REQUIRED` to them: what a harness declares it does, a
 * recording must show, and what it declares it doesn't, no recording may.
 */

const SCRIPTS = import.meta.dirname
const exists = (...path: string[]) => existsSync(join(SCRIPTS, ...path))
/** The scenarios of a harness's current decode pairs (a pair kept from an older build is `<scenario>@<version>`). */
function pairs(harness: string): Set<string> {
  const folder = join(FIXTURE_ROOT, harness, "pairs")
  return new Set(existsSync(folder) ? readdirSync(folder).map((name) => name.split("@")[0]!) : [])
}
const pair = (harness: string, ...scenarios: string[]) => {
  const found = scenarios.find((scenario) => pairs(harness).has(scenario))
  return found && `decode pair \`${found}\``
}
/** A live or harness test script of this harness, by the name scripts follow (`test-<harness>-<what>-live.ts`). */
const script = (harness: string, ...whats: string[]) => {
  for (const what of whats) for (const name of [`test-${harness}-${what}-live.ts`, `test-${harness}-${what}.ts`, `test-${harness}-${what}.mjs`])
    if (exists(name)) return `\`scripts/${name}\``
  return undefined
}
/** A proof run on the real build in a scratch home, kept out of CI: `scripts/prove-<harness>-<what>.ts`. */
const proof = (harness: string, what: string) => {
  const name = `prove-${harness}-${what}.ts`
  return exists(name) ? `\`scripts/${name}\`` : undefined
}
/** The first of `files` that names the harness, as a string or an identifier (`claudeCloudSignIn`): a test that covers its case. */
const mentions = (files: readonly string[], harness: string) => {
  const named = new RegExp(`(?<![A-Za-z])${harness}(?![a-z])`, "i")
  const file = files.find((each) => exists(each) && named.test(readFileSync(join(SCRIPTS, each), "utf8")))
  return file && `\`scripts/${file}\``
}

/** What the harness's recordings show, each replayed through its decoder. */
export interface RecordingsShow {
  recordings: number
  text: boolean
  thinking: boolean
  tools: boolean
  toolOutput: boolean
  context: boolean
  tokens: boolean
  cost: boolean
}

const shown = new Map<string, RecordingsShow>()
/** Replays every recording of a harness (fixtures and decode pairs) once, for what it shows. */
export async function recordingsShow(harness: string): Promise<RecordingsShow> {
  const known = shown.get(harness)
  if (known) return known
  const show: RecordingsShow = { recordings: 0, text: false, thinking: false, tools: false, toolOutput: false, context: false, tokens: false, cost: false }
  const folder = join(FIXTURE_ROOT, harness)
  const files = existsSync(folder) ? readdirSync(folder).filter((name) => name.endsWith(".json")).map((name) => join(folder, name)) : []
  for (const scenario of existsSync(join(folder, "pairs")) ? readdirSync(join(folder, "pairs")).sort() : []) files.push(join(folder, "pairs", scenario, "capture.jsonl"))
  for (const file of files) {
    const recording = await readRecording(file)
    const running = new Set<string>()
    for (const { decoded } of replayed(decoderFor(harness).open(recording.session), recording))
      for (const item of decoded) {
        if (item.kind === "state") {
          const usage = item.patch.usage
          if (usage?.used !== undefined) show.context = true
          if (usage?.tokens) show.tokens = true
          if (usage?.cost) show.cost = true
          continue
        }
        if (item.kind !== "update") continue
        const update = item.update
        if (update.kind === "text") show.text = true
        else if (update.kind === "thinking") show.thinking = true
        else if (update.kind === "tool") {
          show.tools = true
          if (/^(?:pending|in_progress|running)$/.test(update.status)) running.add(update.id)
        } else if (update.kind === "tool-update") {
          // Output while the call still runs: appended, or whole on an update that leaves it running.
          const ongoing = update.status === undefined ? running.has(update.id) : /^(?:pending|in_progress|running)$/.test(update.status)
          if (update.outputAppend || (update.output && ongoing)) show.toolOutput = true
          if (update.status !== undefined && !ongoing) running.delete(update.id)
        }
      }
    show.recordings++
  }
  shown.set(harness, show)
  return show
}

type Proof = (harness: string, host: ProviderHost, show: RecordingsShow) => string | undefined

const recorded = (field: keyof Omit<RecordingsShow, "recordings">): Proof => (_harness, _host, show) => show[field] ? "its recordings show it" : undefined
const catalogRole = (role: "reasoning" | "speed"): Proof => (harness) => recordedCatalog(harness)?.models.some((model) => model.options.some((option) => option.role === role)) ? "its recorded catalog lists it" : undefined
const live = (host: ProviderHost, harness: string) => host.liveDrivers.get(harness)!
const layerVerified = (key: "instructions" | "toolServing" | "environment" | "hooks" | "interception" | "removal"): Proof => (harness, host) => {
  const support = live(host, harness).layer[key]
  if (support.kind === "native" && support.verified) return `\`harness:layer\` on ${support.verified.version}`
  return mentions(["test-mako-layer.ts"], harness)
}

/** `npm run harness:instructions`'s table for the harness, recorded with every file reaching it or declared absent. */
const instructionsProven: Proof = (harness) => {
  const file = join(SCRIPTS, "fixtures", "instructions", `${harness}.json`)
  if (!existsSync(file)) return undefined
  const recorded = InstructionsEvidence.parse(JSON.parse(readFileSync(file, "utf8")))
  return recorded.rows.every((row) => (row.mako !== "-" || row.absent !== undefined) && !row.twice) ? `\`harness:instructions\` on ${recorded.version}` : undefined
}

/** Mako's pinned build of the harness in `harness-builds.ts`, at its tested version. */
const pinnedAtTested = (harness: string, host: ProviderHost): string | undefined => {
  const tested = host.updateSources.get(harness)?.versions?.tested
  return tested && HARNESS_BUILDS.builds[harness]?.version === tested ? `\`harness-builds.ts\` pins ${tested} for ${Object.keys(HARNESS_BUILDS.builds[harness]!.targets).length} targets` : undefined
}

/** Each entry's proof for one harness, or undefined where the repository holds none of that harness's. */
export const CONTRACT_PROOFS = {
  start: (harness) => pair(harness, "read-and-answer", "text-reply"),
  resume: (harness) => pair(harness, "resumed-turn", "resumed"),
  moveFolder: (harness, host) => {
    const resume = live(host, harness).resume
    const named = resume.kind === "native" ? (resume.elsewhere ?? resume.staysPut)?.verified.match(/scripts\/[\w.-]+/)?.[0] : undefined
    return named && existsSync(join(SCRIPTS, "..", named)) ? `\`${named}\`` : script(harness, "relocate")
  },
  crossDevice: (harness) => mentions(["test-cloud-sign-ins.ts", "test-cloud-key-sign-ins.ts"], harness),
  turnRecovery: (harness, host) => {
    const recovery = live(host, harness).turnRecovery
    return recovery.kind === "continues" && recovery.tests.every((test) => existsSync(join(SCRIPTS, "..", test))) ? recovery.tests.map((test) => `\`${test}\``).join(", ") : undefined
  },
  queue: () => "`scripts/test-message-queue.ts`, Mako's own queue",
  steer: (harness) => pair(harness, "steered-shell"),
  interrupt: (harness) => pair(harness, "stopped-shell"),
  hibernate: (harness) => pair(harness, "resumed-turn", "resumed"),
  background: (harness) => pair(harness, "still-running", "monitor-event", "stopped-shell"),
  roster: (harness) => pair(harness, "subagent") ?? script(harness, "subagents"),
  compaction: (harness) => pair(harness, "compaction"),
  promptSuggestions: (harness) => mentions(["test-prompt-suggestions.ts"], harness),
  sessionTitle: (harness) => mentions(["test-one-shot.ts"], harness),
  oneShot: (harness) => mentions(["test-one-shot.ts"], harness),
  text: recorded("text"),
  thinking: recorded("thinking"),
  tools: recorded("tools"),
  backgroundRows: (harness) => mentions(["test-background-rows.tsx"], harness),
  toolOutput: (harness, host, show) => recorded("toolOutput")(harness, host, show) ?? script(harness, "live-files", "shell-output"),
  planning: (harness) => pair(harness, "plan-mode") ?? (exists("fixtures", "native-decoding", harness, "plan-artifact.json") ? "fixture `plan-artifact`" : undefined),
  approvals: (harness) => script(harness, "approvals", "permissions", "permission-observer", "permission-settings") ?? mentions(["test-approval-reconciliation.ts", "test-native-approval-evidence.ts", "test-live-approvals.ts"], harness),
  questions: (harness) => pair(harness, "question"),
  modes: (harness) => readFileSync(join(SCRIPTS, "..", "src", "dev", "mock-bridge.ts"), "utf8").includes(`["${harness}",`) ? "`src/dev/mock-bridge.ts` modes, copied from the wire" : undefined,
  models: (harness) => recordedCatalog(harness) ? "its recorded catalog" : undefined,
  reasoning: catalogRole("reasoning"),
  fast: catalogRole("speed"),
  modelRoutes: (harness) => mentions(["test-model-connections.ts"], harness),
  contextMeter: recorded("context"),
  spend: recorded("tokens"),
  cost: recorded("cost"),
  limits: (harness) => script(harness, "usage", "limits") ?? mentions(["test-account-usage.ts"], harness),
  modelTrace: (harness) => mentions(["test-model-trace.ts"], harness),
  contextBreakdown: (harness) => script(harness, "context") ?? mentions(["test-session-usage.ts"], harness),
  limitsRead: (harness) => mentions(["test-account-usage.ts"], harness),
  outsideMako: (harness) => mentions(["test-usage.ts"], harness),
  accounts: (harness) => script(harness, "accounts") ?? mentions(["test-account-threads.ts", "test-account-profiles.ts"], harness),
  signIn: (harness) => script(harness, "connection", "sign-in", "login", "auth") ?? mentions(["test-sign-in-pause.ts", "test-acp-authentication.ts", "test-account-login.ts", "test-account-profiles.ts"], harness),
  signInChanges: (harness) => mentions(["test-sign-in-watch.ts"], harness),
  severalAccounts: (harness) => proof(harness, "account-switch") ?? mentions(["test-account-profiles.ts"], harness),
  accountContinuation: (harness) => proof(harness, "account-switch"),
  limitDetection: (harness) => mentions(["test-provider-failure.ts", "test-delivery-retry.ts", "test-account-usage.ts"], harness),
  mcp: layerVerified("toolServing"),
  instructions: layerVerified("instructions"),
  projectInstructions: instructionsProven,
  environment: layerVerified("environment"),
  hooks: layerVerified("hooks"),
  nativeTools: (harness, host, show) => layerVerified("interception")(harness, host, show) ?? layerVerified("removal")(harness, host, show),
  personMcp: (harness) => exists("fixtures", "native-authoring", harness) ? "fixtures `native-authoring`, round-tripped by `test-native-authoring.ts`" : undefined,
  skills: (harness) => exists("fixtures", "native-vocabulary", `${harness}-concepts.json`) ? "its concepts, checked against the build (`harness:concepts`)" : undefined,
  subagents: (harness) => pair(harness, "subagent", "subagent-wake") ?? script(harness, "subagents"),
  fork: (harness) => script(harness, "fork") ?? mentions(["test-record-forks.ts"], harness),
  rewind: () => "`scripts/test-native-rewind.ts`, Mako's own checkpoint",
  images: (harness) => pair(harness, "image-prompt"),
  files: (harness) => pair(harness, "file-prompt") ?? mentions(["test-attachment-pipeline.ts"], harness),
  checkpoint: (harness) => pair(harness, "resumed-turn", "resumed"),
  sessionStore: (harness) => pairs(harness).size ? "its decode pairs, each live wire beside the store it wrote" : undefined,
  versions: (harness) => pairs(harness).size ? "its current decode pairs, recorded on the tested build" : undefined,
  restoreGate: (harness, host) => host.updateSources.get(harness)?.versions?.interchangeable ? "`scripts/measure-cross-version.ts`" : undefined,
  install: (harness, host) => pinnedAtTested(harness, host) ?? mentions(["test-runtime-updates.ts"], harness),
  // Every registered harness's reader, unpointed and pointed, through a sealed host's launch.
  sealedLaunch: () => "`scripts/test-real-model-guard.ts`, a sealed launch of each harness refused and then started on a stand-in",
  pinnedBuild: pinnedAtTested,
  cloudSignIn: (harness) => mentions(["test-cloud-sign-ins.ts", "test-cloud-key-sign-ins.ts"], harness),
  cloudMachine: (harness, host) => pinnedAtTested(harness, host) ?? (host.updateSources.get(harness)?.versions?.bundled ? "its bundled SDK, in Mako's lockfile" : undefined),
  cloud: (harness, host) => {
    const cloud = host.harnesses.get(harness)?.cloud
    return cloud?.kind === "available" ? cloud.verified : undefined
  },
} as const satisfies Record<ContractKey, Proof>

/**
 * Entries a harness can't declare without proof: a declared capability its recordings or decode pairs must show, and,
 * for what recordings show, a declared lack none may contradict.
 */
export const REQUIRED: readonly ContractKey[] = ["resume", "steer", "interrupt", "roster", "text", "thinking", "tools", "toolOutput", "planning", "questions", "reasoning", "fast", "images", "files", "subagents"]
/** Of those, the ones a recording would show were the declaration of a lack wrong. */
export const CONTRADICTED_BY_RECORDINGS: readonly ContractKey[] = ["text", "thinking", "tools", "toolOutput", "reasoning", "fast"]

/** A required proof no recording of the harness can give, with why: it's held some other way, or not at all. */
export const UNRECORDABLE = new Map<string, ReadonlyMap<ContractKey, string>>([
  ["opencode", new Map<ContractKey, string>([
    ["reasoning", "Its models are the person's own providers', so Mako records no catalog of them (`defaults.none`); a provider's variants are its reasoning levels."],
  ])],
])

/**
 * A required proof a harness doesn't have yet, each with why and what will give it. The suite fails once the proof
 * exists, so each is dropped as it lands.
 */
export const AWAITING_PROOF = new Map<string, ReadonlyMap<ContractKey, string>>()

/** Where one harness stands on one entry, for the checklist: its declaration, and the proof found if it's implemented. */
export function contractCell(capability: Capability, proof: string | undefined): string {
  if (capability.state === "implemented") return proof ? "proven" : "declared"
  if (capability.state === "default") return "default"
  if (capability.state === "no-op") return "no-op"
  return capability.by === "mako" ? "**gap**" : "none"
}

/** Every entry's proof for one harness. */
export async function contractProofs(harness: string, host: ProviderHost): Promise<Record<ContractKey, string | undefined>> {
  const show = await recordingsShow(harness)
  // SAFETY: built from every key of CONTRACT_PROOFS, which covers ContractKey.
  return Object.fromEntries(Object.entries(CONTRACT_PROOFS).map(([key, proof]) => [key, (proof as Proof)(harness, host, show)])) as Record<ContractKey, string | undefined>
}

