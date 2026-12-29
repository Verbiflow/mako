import { cloudAvailable, cloudMakoLacks } from "@mako/host/contracts/cloud-placement"
import assert from "node:assert/strict"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { readableHarnesses } from "@mako/sessions"
import { createProviderHost, type ProviderHost } from "@mako/host/harnesses/host"
import {
  installHarness,
  lacks,
  type HarnessDefinition,
  type HarnessFamily,
} from "@mako/host/harnesses/harness-definition"
import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import type { LoadedLiveDriver } from "@mako/host/harnesses/session-code"
import type { AdmittedLiveDriver, ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { capabilityText, harnessLacks, liveCapabilities, makoLacks, resumesFromWindows, LIVE_CAPABILITY_KEYS } from "@mako/host/harnesses/live-capabilities"
import { HARNESS_USAGE_KEYS } from "@mako/host/contracts/harness-usage"
import { HARNESS_FEATURE_KEYS, HARNESS_FEATURES, makosOwn, native, shownAs, TOOL_ROWS, type FeatureDeclarations } from "@mako/host/contracts/harness-features"
import type { ProviderRegistry, ProviderCapability } from "@mako/host/harnesses/registry"
import { CLOUD_PATH, FACES_PATH, GENERATED_PATH, IDS_PATH, renderHarnessCloud, renderHarnessDescriptors, renderHarnessFaces, renderHarnessIds } from "./harness-descriptors.ts"
import { GENERATED_PATH as CHECKLIST_PATH, missingSteps, renderHarnessChecklist } from "./harness-checklist.ts"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { VOCABULARIES } from "@mako/sessions/harnesses"
import { VOCABULARIES as SOURCE_VOCABULARIES } from "../packages/sessions/src/harnesses/index.ts"
import { compareVersions } from "@mako/host/contracts/runtime-version"
import { z } from "zod"
import { currentPairVersions } from "./native-decoding.ts"
import { CONTRACT_KEYS, HARNESS_CONTRACT } from "@mako/host/harnesses/harness-contract"
import { AWAITING_PROOF, CONTRACT_PROOFS, contractCell, contractProofs, CONTRADICTED_BY_RECORDINGS, REQUIRED, UNRECORDABLE } from "./harness-contract-proofs.ts"
import { placed } from "@mako/host/harnesses/sealed-launch"
import { HARNESS_RUNS_AS } from "@mako/host/harnesses/harness-list"
import { HARNESS_MODEL_ENDPOINTS } from "@mako/host/harnesses/model-endpoints"

// What this reads of @mako/sessions comes from its build (`dist`), the host's from source: a build older than its
// source names the vocabularies' versions from before, which read as records out of step with `tested` (a worktree's
// sessions build from before Cursor 1.4.0 said "cursor's tools name 1.3.1"). Say that first, in its own words.
const stale = VOCABULARIES.filter((built) => {
  const source = SOURCE_VOCABULARIES.find((entry) => entry.harness === built.harness)
  return source?.checked.version !== built.checked.version || source.concepts?.checked.version !== built.concepts?.checked.version
}).map((built) => built.harness)
assert.deepEqual(stale, [], `@mako/sessions' build is older than its source for ${stale.join(", ")}: run npm run -s build --workspace @mako/sessions, then this again`)


const nativeStores = new NativeStores(false)

const providerHost = createHarnessHost(detachedHarnessContext(nativeStores))

/**
 * A harness is one definition that names every capability family. These
 * checks hold every installed harness to that, so a family a harness skipped
 * fails here rather than going missing in some screen.
 */

const families = {
  hooks: "hooks",
  commands: "commands",
  toolEditing: "toolEditing",
  skillEditing: "skillEditing",
  mcpEditing: "mcpEditing",
  live: "liveDrivers",
  decoder: "decoders",
  profile: "profiles",
  accounts: "accountCapabilities",
  acp: "acpSources",
  nativeRunner: "nativeRunners",
  oneShot: "oneShots",
  processProbe: "processProbes",
  mcp: "mcpSources",
  skills: "skillSources",
  connection: "connections",
  updates: "updateSources",
  usageHistory: "usageHistories",
  artifactPreview: "artifactPreviews",
} as const satisfies Record<HarnessFamily, Exclude<keyof ProviderHost, "harnesses">>

// SAFETY: `families` satisfies a record over exactly the HarnessFamily keys.
const familyNames = Object.keys(families) as HarnessFamily[]

type CapabilityLookup = Pick<ProviderRegistry<ProviderCapability>, "list" | "get">
const registry = (family: HarnessFamily): CapabilityLookup => providerHost[families[family]]

const harnesses = providerHost.harnesses.list()
assert.equal(readFileSync(GENERATED_PATH, "utf8"), renderHarnessDescriptors(providerHost), "src/dev/harness-descriptors.ts is behind the definitions; run npm run harness:descriptors")
assert.equal(readFileSync(FACES_PATH, "utf8"), renderHarnessFaces(providerHost), "src/dev/harness-faces.ts is behind the definitions; run npm run harness:descriptors")
assert.equal(readFileSync(IDS_PATH, "utf8"), renderHarnessIds(providerHost), "src/dev/harness-ids.ts is behind the definitions; run npm run harness:descriptors")
assert.equal(readFileSync(CLOUD_PATH, "utf8"), renderHarnessCloud(providerHost), "src/dev/harness-cloud.ts is behind the definitions; run npm run harness:descriptors")
// Read as whoever records a build reads it, from the file's text: the harnesses that go on with a session recorded in
// another folder are the ones a machine of that build names itself (`mako:move-ready`).
const recorded = z.array(z.object({ provider: z.string(), foreignFolder: z.boolean() })).parse(JSON.parse(readFileSync(GENERATED_PATH, "utf8").split("= ").at(-1)!))
const opensForeign = providerHost.liveDrivers.list().filter(resumesFromWindows).map((driver) => driver.provider)
assert.ok(opensForeign.length > 0)
assert.deepEqual(new Set(recorded.filter((each) => each.foreignFolder).map((each) => each.provider)), new Set(opensForeign), "the generated descriptors name each harness that opens a session from a Windows folder")
assert.deepEqual(new Set(readableHarnesses()), new Set(harnesses.map((entry) => entry.provider)), "every installed harness has a saved-history reader in @mako/sessions, and every reader a harness")
assert.ok(harnesses.length > 0)
assert.equal(new Set(harnesses.map((entry) => entry.provider)).size, harnesses.length)

for (const family of familyNames) {
  for (const capability of registry(family).list()) {
    assert.ok(
      providerHost.harnesses.get(capability.provider),
      `${capability.provider}'s ${family} is registered outside a harness definition`
    )
  }
}

const matrix: string[] = []
for (const { provider, absent } of harnesses) {
  const row: string[] = []
  for (const family of familyNames) {
    const present = registry(family).get(provider) !== undefined
    const reason = absent[family]
    assert.notEqual(present, reason !== undefined, `${provider} must give its ${family} or say why it has none`)
    if (reason) assert.ok(reason.reason.length > 0, `${provider} says why it has no ${family}`)
    row.push(present ? "yes" : reason?.absent === "mako" ? "gap" : "-")
  }
  matrix.push(`${provider.padEnd(9)} ${row.map((cell, index) => cell.padEnd(familyNames[index]!.length + 1)).join("")}`)
  assert.ok(readableHarnesses().includes(provider), `${provider} has a saved-history reader in @mako/sessions`)
  assert.ok(registry("live").get(provider), `${provider} has a live driver`)
  // Its start prefetch, account continuation and layer are required fields, explained (`validateLiveDriver`); the layer
  // never drops the person's own setup.
  assert.equal(providerHost.liveDrivers.get(provider)?.layer.personSetup, "kept", `${provider} keeps the person's own setup under the Mako layer`)
  // Every harness runs on Mako's cloud machines: its sign-in goes there (or says why it can't), as each checked step
  // of the checklist's "Cloud sign-in" requires, and none ships without.
  const cloudSignIn = providerHost.accountCapabilities.get(provider)?.cloudSignIn
  assert.ok(cloudSignIn, `${provider}'s account capability gives cloudSignIn, so its sign-in reaches cloud machines`)
  if (cloudSignIn.chain || cloudSignIn.mirror) assert.ok(cloudSignIn.chain && cloudSignIn.mirror, `${provider}'s rotating sign-in gives both chain and mirror`)
  if (cloudSignIn.unshared !== undefined) assert.ok(cloudSignIn.unshared.trim(), `${provider} says what of its sign-in stays on the Mac`)
  const runner = providerHost.nativeRunners.get(provider)
  if (runner) {
    assert.ok(runner.transport.trim(), `${provider} declares its actual headless transport`)
    assert.ok(runner.launchCredentials.kind === "resolved" || runner.launchCredentials.reason.trim(), `${provider} declares credential resolution or explains its absence`)
  }
}

// A driver whose session code loads at its first use (`session-code.ts`) declares what that code declares, and hands
// on every call that code answers: what the host reads at its start (capabilities, the contract, admission) is what
// runs a session. Installing a harness loads none of it, nor its decoder. Left out of the comparison: what the declared
// driver answers itself, the run ahead and warm-up that load the code and the calls with nothing to do before a session.
const SESSION_CODE_OWN = ["startPrefetch", "hostWarmup", "sessionCode", "stop", "projectFilesUnread", "renewBy"]
/** What admission adds to every driver as the host hands it out (`withExecutionAdmission`), which the loaded one isn't. */
const ADMISSION_OWN: readonly Exclude<keyof AdmittedLiveDriver, keyof ProviderLiveDriver>[] = ["admitAhead", "runtimeOldest", "lingering"]
/** A driver as the host reads it, each call as a mark: what two drivers declare and answer, compared whole. */
const described = (driver: LoadedLiveDriver): string => JSON.stringify(
  Object.fromEntries(Object.entries(driver).filter(([key]) => !SESSION_CODE_OWN.includes(key) && !ADMISSION_OWN.some((own) => own === key))),
  (_key, value) => (value instanceof Function ? "a call" : value),
)
const lazy = providerHost.liveDrivers.list().filter((driver) => driver.sessionCode)
assert.deepEqual(lazy.map((driver) => driver.provider).sort(), ["claude", "cursor", "opencode"], "Claude, Cursor and OpenCode load their session code at their first use")
for (const driver of lazy) assert.equal(driver.sessionCode?.loaded, undefined, `installing ${driver.provider} loads none of its session code`)
for (const driver of lazy) {
  const loaded = await driver.sessionCode!.load()
  assert.deepEqual(JSON.parse(described(driver)), JSON.parse(described(loaded)), `${driver.provider} declares what its session code declares and hands on every call it answers`)
}

// Every harness decodes its native messages through a declared decoder with
// recorded sessions to replay.
for (const harness of harnesses) {
  assert.equal(harness.absent.decoder, undefined, `${harness.provider} decodes through a declared decoder, not inside its driver`)
  const fixtures = join(import.meta.dirname, "fixtures", "native-decoding", harness.provider)
  assert.ok(existsSync(fixtures) && readdirSync(fixtures).some((name) => name.endsWith(".json")), `${harness.provider} has decoding fixtures in ${fixtures}`)
}

const host = createProviderHost(detachedHarnessContext(new NativeStores(false)))
/** Mako's own where it has one, and a lack everywhere else: what a harness with none of its own declares. */
// SAFETY: the entries cover every HARNESS_FEATURE_KEYS key.
const ownless = Object.fromEntries(HARNESS_FEATURE_KEYS.map((key) =>
  [key, { mako: "mako" in HARNESS_FEATURES[key] ? makosOwn() : harnessLacks("test") }])) as FeatureDeclarations
const definition: HarnessDefinition = {
  provider: "example",
  presentation: { mark: { viewBox: "0 0 24 24", paths: [{ d: "M0 0h24v24H0z" }], tint: "currentColor" } },
  diagnostics: {},
  usage: { ...providerHost.harnesses.get("codex")!.usage, resetCredits: harnessLacks("test"), limitSwitch: harnessLacks("test") },
  rendering: { text: harnessLacks("test"), thinking: harnessLacks("test"), tools: harnessLacks("test"), toolOutput: harnessLacks("test") },
  models: { reasoning: harnessLacks("test"), fast: harnessLacks("test") },
  hooks: lacks("test"),
  commands: lacks("test"),
  toolEditing: lacks("test"),
  skillEditing: lacks("test"),
  mcpEditing: lacks("test"),
  severalAccounts: { several: { kind: "unsupported", reason: "test" }, limits: { refusal: "test", reading: "test", scopes: "test", throttle: "test" } },
  live: { ...providerHost.liveDrivers.get("codex")!, accountContinuation: { kind: "unsupported", reason: "test" }, goals: { kind: "mako", reason: "test" }, sideQuestions: { kind: "fork", via: "test", ask: async () => "", close: async () => {} }, review: { kind: "mako", reason: "test" } },
  decoder: lacks("test"),
  profile: providerHost.profiles.get("codex")!,
  accounts: lacks("test"),
  acp: lacks("test"),
  nativeRunner: lacks("test"),
  oneShot: lacks("test"),
  processProbe: lacks("test"),
  mcp: lacks("test"),
  skills: lacks("test"),
  connection: lacks("test"),
  updates: lacks("test"),
  usageHistory: lacks("test"),
  artifactPreview: lacks("test"),
  features: ownless,
  unique: [],
  cloud: cloudMakoLacks("test"),
  modelEndpoint: { via: "test", read: () => placed("http://127.0.0.1:9") },
  runsAs: { executables: ["example"], folders: [], accountVariables: /^EXAMPLE_/ },
}
assert.throws(() => installHarness(host, definition), /example's live capability is filed under codex/)
// Where its model is, which a sealed host reads before it starts it, is every harness's to say.
{
  const { modelEndpoint: _endpoint, ...unplaced } = definition
  // SAFETY: a definition from an older build, before `modelEndpoint` was required: what `installHarness` must refuse.
  assert.throws(() => installHarness(host, unplaced as HarnessDefinition), /doesn't say where its model is/)
}

// What its command is called is every harness's to say, so a script's launch guard knows its launches.
{
  const { runsAs: _runsAs, ...unnamed } = definition
  // SAFETY: a definition from an older build, before `runsAs` was required: what `installHarness` must refuse.
  assert.throws(() => installHarness(host, unnamed as HarnessDefinition), /doesn't say what its command is called/)
  assert.throws(() => installHarness(host, { ...definition, provider: "codex", runsAs: { ...definition.runsAs } }), /aren't the ones HARNESSES and HARNESS_MODEL_ENDPOINTS name/)
}

// Whether a cloud machine runs it is every harness's to say: left out, without words, or claimed with nothing for a
// machine to run or sign in as, the definition is refused before anything installs.
{
  const { cloud: _cloud, ...cloudless } = definition
  // SAFETY: a definition from an older build, before `cloud` was required: what `installHarness` must refuse.
  assert.throws(() => installHarness(host, cloudless as HarnessDefinition), /doesn't say whether a cloud machine runs it/)
  assert.throws(() => installHarness(host, { ...definition, cloud: cloudMakoLacks(" ") }), /must say why a cloud machine doesn't run it/)
  assert.throws(() => installHarness(host, { ...definition, cloud: cloudAvailable("test", "") }), /must say how a cloud machine runs it and where that was proven/)
  assert.throws(() => installHarness(host, { ...definition, cloud: cloudAvailable("test", "test") }), /names no tested build for the machine image/)
  assert.throws(() => installHarness(host, { ...definition, updates: providerHost.updateSources.get("codex")!, cloud: cloudAvailable("test", "test") }), /sign-in doesn't reach one/)
  for (const { provider, cloud, contract } of providerHost.harnesses.list()) {
    assert.ok(cloud, `${provider} declares whether a cloud machine runs it`)
    assert.equal(contract.cloud.state === "implemented", cloud.kind === "available", `${provider}'s contract reads its cloud declaration`)
  }
}

assert.deepEqual(HARNESS_FEATURE_KEYS, Object.keys(HARNESS_FEATURES), "the feature list is the catalog, in its order")
// Shared features are declared under Mako's names, and a declaration the
// rest of the definition contradicts never installs.
const { features: _features, ...featureless } = definition
const { goals: _goals, ...goalless } = ownless
// SAFETY: each is a definition the types refuse, as a JavaScript harness could still send it.
assert.throws(() => installHarness(host, featureless as HarnessDefinition), /doesn't say what it calls Mako's shared features/)
// SAFETY: as above.
assert.throws(() => installHarness(host, { ...definition, features: goalless as FeatureDeclarations }), /declares nothing for Goals/)
for (const [features, refusal] of [
  [{ ...ownless, worktrees: { mako: harnessLacks("test") } }, /says it lacks Worktrees, but Mako's own serves every harness/],
  [{ ...ownless, goals: { mako: shownAs("test") } }, /shows its own Goals without naming it/],
  [{ ...ownless, goals: { native: native(" ", "test"), mako: harnessLacks("test") } }, /must say what it calls Goals and where it has it/],
  [{ ...ownless, review: { mako: TOOL_ROWS } }, /shows Code review in tool rows, but no kind of tool carries it/],
  [{ ...ownless, webSearch: { mako: TOOL_ROWS } }, /shows Web search in tool rows, but its vocabulary has no web-search tool/],
  [{ ...ownless, sideQuestions: { mako: harnessLacks(" ") } }, /must explain where Side questions stands/],
] satisfies [FeatureDeclarations, RegExp][]) {
  assert.throws(() => installHarness(host, { ...definition, features }), refusal)
}
const codexRunsAs = HARNESS_RUNS_AS.get("codex")
const codexEndpoint = HARNESS_MODEL_ENDPOINTS.codex
assert.ok(codexRunsAs && codexEndpoint, "codex's declarations")
assert.throws(() => installHarness(host, { ...definition, provider: "codex", runsAs: codexRunsAs, modelEndpoint: codexEndpoint, features: { ...ownless, webSearch: { mako: harnessLacks("test") } } }),
  /says it lacks Web search, but its vocabulary offers `web_search`/)
assert.throws(() => installHarness(host, { ...definition, live: { ...definition.live, provider: "example" }, profile: { ...definition.profile, provider: "example" }, unique: [{ name: "Goals", native: "test", mako: harnessLacks("test") }] }),
  /lists Goals as its own, but it's Mako's shared Goals/)
assert.throws(() => installHarness(host, { ...definition, live: { ...definition.live, provider: "example" }, profile: { ...definition.profile, provider: "example" }, unique: [{ name: "Fork", native: "test", mako: harnessLacks("test") }] }),
  /lists Fork as its own, but it's the shared capability Fork/)
assert.throws(() => installHarness(host, { ...definition, diagnostics: { runsInSdk: true } }), /runs in an SDK it does not name/)
// The contract's own declarations: a definition without them never installs, and one entry left without words is refused.
const { rendering: _rendering, ...renderless } = definition
const { models: _models, ...modelless } = definition
// SAFETY: definitions the types refuse, as a JavaScript harness could still send them.
assert.throws(() => installHarness(host, renderless as HarnessDefinition), /doesn't say what its sessions show as a turn streams/)
// SAFETY: as above.
assert.throws(() => installHarness(host, modelless as HarnessDefinition), /doesn't say what its model catalog offers beside the models/)
assert.throws(() => installHarness(host, { ...definition, live: { ...definition.live, provider: "example" }, profile: { ...definition.profile, provider: "example" }, rendering: { ...definition.rendering, thinking: harnessLacks(" ") } }),
  /doesn't say where it stands on Thinking/)
// The goal bar drives whichever goal the driver keeps, so the catalog row must say the same.
const examples = { live: { ...definition.live, provider: "example" }, profile: { ...definition.profile, provider: "example" } }
assert.throws(() => installHarness(host, { ...definition, ...examples, live: { ...examples.live, review: providerHost.liveDrivers.get("codex")!.review } }),
  /example declares its review as mako, but its live driver starts the harness's own review/)
assert.throws(() => installHarness(host, { ...definition, ...examples, live: { ...examples.live, goals: providerHost.liveDrivers.get("codex")!.goals } }),
  /example declares its goals as mako, but its live driver keeps them natively/)
assert.throws(() => installHarness(host, { ...definition, ...examples, features: { ...ownless, goals: { native: native("/goal", "test"), mako: shownAs("test") } } }),
  /example declares its goals as harness, but its live driver keeps them in Mako's loop/)
// The side panel asks whoever the driver asks, so the catalog row must say the same.
assert.throws(() => installHarness(host, { ...definition, ...examples, live: { ...examples.live, sideQuestions: providerHost.liveDrivers.get("codex")!.sideQuestions } }),
  /example declares its side questions as mako, but its live driver answers them natively/)
assert.throws(() => installHarness(host, { ...definition, ...examples, features: { ...ownless, sideQuestions: { mako: makoLacks("test") } } }),
  /example declares its side questions as absent, but its live driver answers them from a copy of the session/)
assert.equal(host.harnesses.list().length, 0)
assert.equal(host.hooks.list().length, 0)

assert.throws(() => installHarness(host, {
  ...definition,
  live: { ...definition.live, provider: "example", resume: { kind: "not-built", reason: "test" } },
  profile: { ...definition.profile, provider: "example" },
}), /continued on its native session, which needs native resume/)
assert.equal(host.harnesses.list().length, 0, "a turn recovery without native resume cannot install a partial harness")
assert.equal(host.liveDrivers.list().length, 0)

const nativeRunner = providerHost.nativeRunners.get("codex")!
for (const invalid of [
  { ...nativeRunner, provider: "example", transport: "" },
  { ...nativeRunner, provider: "example", launchCredentials: { kind: "unavailable" as const, reason: "" } },
]) {
  assert.throws(() => installHarness(host, {
    ...definition,
    live: { ...definition.live, provider: "example" },
    profile: { ...definition.profile, provider: "example" },
    nativeRunner: invalid,
  }), /must declare.*headless/)
  assert.equal(host.harnesses.list().length, 0)
  assert.equal(host.liveDrivers.list().length, 0, "invalid headless declarations cannot leave a partially installed harness")
}

for (const field of ["launchEnvironment", "nativeIdentity", "nativeExclusion", "nativePromptIdentity"] as const) {
  assert.throws(() => installHarness(host, {
    ...definition,
    live: { ...definition.live, provider: "example", [field]: undefined },
    profile: { ...definition.profile, provider: "example" },
  }), Error, `a new harness must declare ${field}, including why it is unavailable`)
  assert.equal(host.harnesses.list().length, 0)
  assert.equal(host.liveDrivers.list().length, 0)
}

// A driver whose fields contradict each other never installs. Each field
// carries its own hooks, so only invariants across fields are checked here.
const example = { ...definition, live: { ...definition.live, provider: "example" }, profile: { ...definition.profile, provider: "example" } }
const manual = { turnRecovery: { kind: "manual", reason: "test" } } as const
for (const [harness, refusal] of [
  [{ ...example, live: { ...example.live, modeSwitching: { kind: "single", reason: "test" } } }, /mode switching is single with 4 modes/],
  [{ ...example, live: { ...example.live, steering: { kind: "not-built", reason: " " } } }, /explain its steering declaration/],
  ...example.live.resume.kind === "native" ? [[{ ...example, live: { ...example.live, resume: { ...example.live.resume, wake: "" } } }, /explain its idle wake declaration/] as const] : [],
] as const) {
  assert.throws(() => installHarness(host, harness), refusal)
  assert.equal(host.harnesses.list().length, 0, "a contradicted capability cannot leave a partially installed harness")
}

// The catalog is the driver, projected: changing a field changes what the
// window shows, with the driver's words, and nothing else can disagree.
const codex = example.live
assert.deepEqual(liveCapabilities({ ...codex, steering: { kind: "not-built", reason: "test gap" } }).steering, { state: "absent", by: "mako", reason: "test gap" })
assert.deepEqual(liveCapabilities({ ...codex, contextBreakdown: { kind: "unavailable", reason: "test lack" } }).contextBreakdown, { state: "absent", by: "harness", reason: "test lack" })
const unresumable = liveCapabilities({ ...codex, ...manual, resume: { kind: "unavailable", reason: "test" } })
assert.equal(unresumable.resume.state, "absent")
assert.equal(unresumable.residency.state, "absent", "a process that can't be reopened is never closed when idle")
assert.equal(liveCapabilities(codex).residency.state, "implemented")
assert.ok(codex.resume.kind === "native" && capabilityText(liveCapabilities(codex).residency).includes(codex.resume.wake),
  "residency explains how the harness wakes, in the driver's words")

// Every installed harness states every live capability, with its words.
for (const harness of harnesses) {
  for (const key of LIVE_CAPABILITY_KEYS) {
    const capability = harness.capabilities[key]
    assert.ok(capability, `${harness.provider} declares ${key}`)
    assert.ok((capability.state === "implemented" ? capability.via : capability.reason).trim(), `${harness.provider} explains ${key}`)
  }
  for (const key of HARNESS_USAGE_KEYS)
    assert.ok(capabilityText(harness.usage[key]).trim(), `${harness.provider} says what it reports for usage ${key}, or why it reports none`)
  assert.deepEqual(harness.usage.contextBreakdown, harness.capabilities.contextBreakdown, `${harness.provider}'s context breakdown is its live driver's`)
  assert.equal(harness.usage.outsideMako.state === "implemented", !harness.absent.usageHistory, `${harness.provider}'s spend outside Mako is its usage history`)
}

// Every harness says what it calls each shared feature and where Mako stands on it.
for (const harness of harnesses) {
  for (const key of HARNESS_FEATURE_KEYS) {
    const { native: own, mako } = harness.features[key]
    assert.ok(capabilityText(mako).trim(), `${harness.provider} says where ${HARNESS_FEATURES[key].name} stands`)
    if (mako.state === "implemented" && mako.through === "harness") assert.ok(own?.name.trim(), `${harness.provider} names its own ${HARNESS_FEATURES[key].name}`)
  }
  for (const { name, mako } of harness.unique)
    assert.ok(capabilityText(mako).trim(), `${harness.provider}'s ${name} says where it shows`)
  assert.equal(harness.artifacts.state === "implemented", !harness.absent.artifactPreview, `${harness.provider}'s artifact previews are its artifactPreview family`)
}

// Each harness's versions are declared once, on its updates source, and
// every per-version record Mako keeps is held to its tested version: the
// vocabulary's tools and concepts, the native-tools recording, the current
// decode pairs (each replays its capture through the decoder beside the
// store the same session wrote, and the bump records them again; a pair kept
// from another build is `<scenario>@<version>`, and a standalone decoder
// fixture names the build it was captured from, since the decoders read
// every build's sessions) and the concepts fixture, and for a bundled
// runtime the
// package in Mako's lockfile. A record that names another version fails
// here, unless it's listed below with why.
const RECORD_EXCEPTIONS = new Map<string, Map<"concepts" | "concepts fixture", string>>()
const VersionField = z.object({ version: z.string().optional() })
const ShippedPackage = z.object({ version: z.string(), claudeCodeVersion: z.string().optional() })
const Lockfile = z.object({ packages: z.record(z.string(), z.object({ version: z.string().optional() })) })
const plain = (version: string) => version.replace(/^SDK /, "")
const keptBuilds = z.object({ builds: z.array(z.object({ harness: z.string(), version: z.string(), target: z.string() }).loose()) })
  .parse(JSON.parse(readFileSync(join(import.meta.dirname, "..", "vendor", "harness-builds", "sources.json"), "utf8"))).builds
const lockfile = Lockfile.parse(JSON.parse(readFileSync(join(import.meta.dirname, "..", "package-lock.json"), "utf8")))
for (const { provider } of harnesses) {
  const source = providerHost.updateSources.get(provider)
  const versions = source?.versions
  assert.ok(versions, `${provider} declares the versions Mako runs on its updates source`)
  const { tested, oldest } = versions
  assert.ok(versions.checked.on.trim() && versions.checked.how.trim(), `${provider} says when and how its versions were checked`)
  if (oldest !== undefined) assert.ok(compareVersions(oldest, tested) <= 0, `${provider}'s oldest is not newer than its tested version`)
  for (const [feature, floor] of Object.entries(versions.features ?? {})) {
    assert.ok(floor.evidence.trim(), `${provider}'s floor for ${feature} names its evidence`)
    assert.ok(compareVersions(floor.version, tested) <= 0, `${provider}'s floor for ${feature} is a version Mako tested`)
    if (oldest !== undefined) assert.ok(compareVersions(floor.version, oldest) > 0, `${provider}'s floor for ${feature} is above its oldest, or it would never apply`)
  }
  const mismatches: string[] = []
  const exceptions = RECORD_EXCEPTIONS.get(provider)
  const record = (name: "tools" | "concepts" | "native tools" | "decode pairs" | "concepts fixture", found: string | undefined) => {
    const excused = name === "concepts" || name === "concepts fixture" ? exceptions?.get(name) : undefined
    if (excused) {
      assert.notEqual(found, tested, `${provider}'s ${name} now name tested ${tested}; drop its exception`)
      return
    }
    if (found !== tested) mismatches.push(`${name} name ${found ?? "no version"}`)
  }
  const vocabulary = VOCABULARIES.find((entry) => entry.harness === provider)
  assert.ok(vocabulary, `${provider} has a vocabulary`)
  record("tools", plain(vocabulary.checked.version))
  record("concepts", vocabulary.concepts && plain(vocabulary.concepts.checked.version))
  const recordings = readdirSync(join(import.meta.dirname, "fixtures", "native-tools"))
    .map((name) => name.match(new RegExp(`^${provider}-(.+)\\.json$`))?.[1])
    .filter((version) => version !== undefined)
    .sort(compareVersions)
  record("native tools", recordings.at(-1))
  const pairs = await currentPairVersions(provider)
  record("decode pairs", pairs.length ? pairs.join(" and ") : undefined)
  const concepts = join(import.meta.dirname, "fixtures", "native-vocabulary", `${provider}-concepts.json`)
  record("concepts fixture", existsSync(concepts) ? VersionField.parse(JSON.parse(readFileSync(concepts, "utf8"))).version : undefined)
  assert.deepEqual(mismatches, [], `${provider} tested ${tested}: ${mismatches.join(", ")}. Review the recordings before updating packages/sessions/src/harnesses/${provider}.ts and the checked evidence in versions.ts.`)
  // A harness whose builds Mako keeps pins each target's archive of exactly `tested` (scripts/lib/harness-builds.mjs).
  if (versions.kept) {
    const pinned = keptBuilds.filter((build) => build.harness === provider)
    assert.deepEqual(pinned.map((build) => build.target).sort(), [...versions.kept.targets].sort(), `${provider} pins an archive for each target it keeps; run npx tsx scripts/bump-harness-versions.ts ${provider} --keep`)
    for (const build of pinned) assert.equal(build.version, tested, `${provider}'s kept ${build.target} archive is of ${build.version}, not the tested ${tested}; move it with the bump`)
  } else assert.ok(!keptBuilds.some((build) => build.harness === provider), `${provider} keeps no builds, so it pins no archive`)
  // A pinned install's files and digests are of exactly `tested`, so moving one moves the other (the bump writes both).
  if (versions.digests) {
    const pinned = z.object({ version: z.string(), builds: z.record(z.string(), z.object({ url: z.string(), sha512: z.string() })) })
      .parse(await import(join(import.meta.dirname, "..", "packages", "host", "src", "harnesses", provider, versions.digests.file)))
    assert.equal(pinned.version, tested, `${provider}'s ${versions.digests.file} holds the files of ${pinned.version}, not the tested ${tested}; move them with the bump`)
    assert.deepEqual(Object.keys(pinned.builds).sort(), [...versions.digests.targets].sort(), `${provider}'s ${versions.digests.file} has a file for each target it declares`)
  }
  if (versions.bundled) {
    const locked = lockfile.packages[`node_modules/${versions.bundled.package}`]
    assert.equal(locked?.version, versions.bundled.version, `${provider}'s bundled ${versions.bundled.package} is the one in Mako's lockfile`)
    // The Agent SDK names the Claude Code build it ships; Cursor's SDK is the runtime itself.
    const shipped = ShippedPackage.parse(JSON.parse(readFileSync(join(import.meta.dirname, "..", "node_modules", versions.bundled.package, "package.json"), "utf8")))
    assert.equal(shipped.version, versions.bundled.version, `${provider}'s installed ${versions.bundled.package} is the lockfile's; run npm install`)
    assert.equal(shipped.claudeCodeVersion ?? shipped.version, tested, `${provider}'s tested version is the build ${versions.bundled.package} ${versions.bundled.version} ships`)
  }
}

// The harness contract: every entry read for every harness, with its words; each required entry proven by the
// harness's own recordings, decode pairs or tests, or excused by name; and no declared lack a recording contradicts.
const contractCells = new Map<string, Record<string, string>>()
for (const { provider, contract } of harnesses) {
  const proofs = await contractProofs(provider, providerHost)
  for (const key of CONTRACT_KEYS) {
    assert.ok(capabilityText(contract[key]).trim(), `${provider} says where it stands on ${HARNESS_CONTRACT[key].label}`)
    const awaiting = AWAITING_PROOF.get(provider)?.get(key) ?? UNRECORDABLE.get(provider)?.get(key)
    if (proofs[key] && AWAITING_PROOF.get(provider)?.has(key))
      assert.fail(`${provider}'s ${HARNESS_CONTRACT[key].label} is proven now (${proofs[key]}); drop it from AWAITING_PROOF`)
    if (!REQUIRED.includes(key)) continue
    if (contract[key].state === "implemented")
      assert.ok(proofs[key] || awaiting, `${provider} declares ${HARNESS_CONTRACT[key].label}, but nothing of its own proves it (${HARNESS_CONTRACT[key].proof}): record it, or say in AWAITING_PROOF why not yet`)
    else if (CONTRADICTED_BY_RECORDINGS.includes(key))
      assert.equal(proofs[key], undefined, `${provider} declares no ${HARNESS_CONTRACT[key].label}, but ${proofs[key]}`)
  }
  contractCells.set(provider, Object.fromEntries(CONTRACT_KEYS.map((key) => [key, contractCell(contract[key], proofs[key]).replaceAll("*", "")])))
}
assert.deepEqual(Object.keys(CONTRACT_PROOFS), [...CONTRACT_KEYS], "every contract entry has its proof rule, in the catalog's order")

// The new-harness checklist is generated from the code, and every installed harness passes its checked steps.
assert.equal(readFileSync(CHECKLIST_PATH, "utf8"), await renderHarnessChecklist(), "docs/adding-a-harness.md is behind the code; run npm run harness:checklist")
for (const { provider } of harnesses) assert.deepEqual(missingSteps(provider), [], `${provider} misses steps of docs/adding-a-harness.md`)

console.log(`${"".padEnd(10)}${familyNames.join(" ")}`)
for (const line of matrix) console.log(line)
console.log(`\n${"".padEnd(20)}${harnesses.map(({ provider }) => provider.slice(0, 11).padEnd(12)).join("")}`)
for (const key of CONTRACT_KEYS) console.log(`${key.padEnd(20)}${harnesses.map(({ provider }) => (contractCells.get(provider)?.[key] ?? "?").padEnd(12)).join("")}`)
console.log("PASS: every harness names each capability family and every contract entry, proves what the contract requires, has a live driver and a saved-history reader, and passes the generated checklist")
