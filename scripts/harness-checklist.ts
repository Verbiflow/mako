import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { readableHarnesses } from "@mako/sessions"
import { VOCABULARIES } from "@mako/sessions/harnesses"
import { type Capability } from "@mako/host/contracts/harness-capabilities"
import { HARNESS_USAGE_KEYS, HARNESS_USAGE_LABELS } from "@mako/host/contracts/harness-usage"
import { DECLARATION_SHOWS, HARNESS_FEATURE_KEYS, HARNESS_FEATURES, type HarnessFeature, type UniqueCapability } from "@mako/host/contracts/harness-features"
import { HARNESS_FAMILIES, type HarnessFamily } from "@mako/host/harnesses/harness-definition"
import { AGENT_CLIS } from "@mako/host/contracts/native-calls"
import { harnessLabel } from "@mako/host/harnesses/harness-descriptors"
import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import { CONTRACT_AREAS, CONTRACT_KEYS, HARNESS_CONTRACT, type ContractArea, type ContractKey } from "@mako/host/harnesses/harness-contract"
import { contractCell, contractProofs } from "./harness-contract-proofs.ts"
import { PAIRS_FOLDER } from "./decode-compare.ts"
import { recordedCatalog } from "./model-catalogs.ts"
import { FIXTURE_ROOT } from "./native-decoding.ts"
import { NO_SOURCE, storedDefinitions } from "./native-tools.ts"
import { HARNESS_BUILDS } from "@mako/host/harnesses/harness-builds"
import { NativeStores } from "@mako/sessions/read-only-sqlite"

const nativeStores = new NativeStores(false)

const providerHost = createHarnessHost(detachedHarnessContext(nativeStores))

/**
 * Writes `docs/adding-a-harness.md`: what a new harness must implement, from
 * the code that requires it. The steps to build in order come from
 * `BUILD_STEPS` below, the contract's entries from `HARNESS_CONTRACT` with
 * the proofs `harness-contract-proofs.ts` finds, and the definition's
 * families, usage and shared features from their catalogs.
 * `test-harness-definitions.ts` fails when the page is stale or a harness
 * misses a checked step. `--check` does the first.
 *
 *   npm run harness:checklist [-- --check]
 */

export const GENERATED_PATH = join(import.meta.dirname, "..", "docs", "adding-a-harness.md")

interface Step {
  title: string
  what: string
  enforcedBy: string
  /** Where one harness stands: done, a reason it declares instead, or what is missing. Absent when only the enforcing test can tell. */
  check?(harness: string): { done: true; reason?: string; gap?: true } | { done: false; missing: string }
}

const done = { done: true } as const
const missing = (what: string) => ({ done: false, missing: what }) as const
const jsonIn = (folder: string) => existsSync(folder) && readdirSync(folder).some((name) => name.endsWith(".json"))
const decoderBaselines = Object.keys(JSON.parse(readFileSync(join(import.meta.dirname, "perf-decoders-baseline.json"), "utf8")))

/**
 * Everything a harness needs beyond the definition's own fields, in the order to build it: each step with what it
 * asks, the test that enforces it, and where the repository shows it, a check of every installed harness.
 */
export const BUILD_STEPS: readonly Step[] = [
  {
    title: "Vocabulary",
    what: "A module in `packages/sessions/src/harnesses/`, added to `VOCABULARIES`: every tool with its kind, keys, aliases and MCP names, its usage field map, its concepts (instructions, hooks, skills, commands, agents, MCP files, output, models), and its record storage. Tool rows, usage and history all read it, so it comes first.",
    enforcedBy: "`test-harness-vocabulary.ts`, `test-tool-identity.ts`, `audit:tools -- --unresolved`",
    check: (harness) => VOCABULARIES.some((vocabulary) => vocabulary.harness === harness) ? done : missing("no vocabulary module"),
  },
  {
    title: "Saved history",
    what: "A `SessionProvider` in `@mako/sessions`, added to `SAVED_HISTORY_READERS` (`readers.ts`), opening any SQLite store only through the host's `NativeStores`. A store that holds the live wire feeds the live decoder (`AcpSavedTurns` for ACP); otherwise it reads through the vocabulary. A JSONL store gets a follower.",
    enforcedBy: "`test-harness-definitions.ts`, `test-follow-convergence.ts`, the session flows' `switch`",
    check: (harness) => readableHarnesses().includes(harness) ? done : missing("no saved-history reader"),
  },
  {
    title: "Record storage",
    what: "The vocabulary's `storage`: each encoding a record's file is written in, and each way its history departs from the record's lines in order (`HistoryLayout`: continues, branches, rewinds, holds-undo, copies, generations), with the native field that marks it. The reader reads files through `record-files.ts`. Each declared answer is proved against a store built for it.",
    enforcedBy: "`packages/sessions/test/record-storage.mjs`, which fails on a declared answer without a proof",
    check: (harness) => VOCABULARIES.find((vocabulary) => vocabulary.harness === harness)?.storage ? done : missing("no storage declaration"),
  },
  {
    title: "Decoder fixtures",
    what: "Real sessions recorded into `scripts/fixtures/native-decoding/<harness>`, until coverage lists no declared kind.",
    enforcedBy: "`test-harness-definitions.ts`, `test:decoders`",
    check: (harness) => jsonIn(join(FIXTURE_ROOT, harness)) ? done : missing("no decoding fixtures"),
  },
  {
    title: "The definition",
    what: "`packages/host/src/harnesses/<harness>/index.ts` calling `installHarness(host, definition)`, added to `HARNESSES` in `harness-list.ts` with what it runs as (its place there is Mako's order), its install to the table `harness-host.ts` keys by that list and its `modelEndpoint` to the one in `model-endpoints.ts`, which the compiler then asks for. Fill every field the contract below names: the families (a capability, `lacks(reason)` where the harness has none, `notBuilt(reason)` where Mako hasn't built it), the live driver (an ACP agent is a `ProviderAcpSource` run by `createAcpLiveDriver`; any other loads the code that runs its sessions at its first use, through `loadedAtFirstUse` in `session-code.ts` or a dynamic import as Codex's does, so a host that never starts it never reads that code), the decoder as a `DecoderLoader` that imports it, `usage`, `rendering`, `models`, `features` and `unique`. Then `npm run harness:descriptors`.",
    enforcedBy: "the types, `installHarness`, `test-harness-definitions.ts` (a driver whose session code loads later declares what that code does), `test:seventh-harness`, `check:host-headless` (what a start loads)",
    check: (harness) => providerHost.harnesses.get(harness) ? done : missing("not installed"),
  },
  {
    title: "Hooks, commands and MCP authoring",
    what: "The `hooks`, `commands` and `mcpEditing` families on the shared editors (`packages/host/src/tools/authoring-*.ts`), each source in the harness's order with its scope and trust, or `lacks`/`notBuilt`. Config shapes in `scripts/fixtures/native-authoring/<harness>`, with no real credential. `npm run harness:authoring -- <harness> <family>` previews a change.",
    enforcedBy: "`test-native-authoring.ts` (round trips, disabled entries, redaction, stale previews), `test-harness-concepts.ts` (every source is a place the harness reads), `test:native-authoring-live` (the harness reads back what Mako wrote)",
    check: (harness) => existsSync(join(import.meta.dirname, "fixtures", "native-authoring", harness)) ? done : missing("no authoring fixtures"),
  },
  {
    title: "Models",
    what: "A profile loader listing its models through its own discovery, `defaults.work` (or `defaults.none` with why), and `unavailable` on a model it lists but refuses. `npm run harness:catalogs -- --harness <harness>` records the catalog `models.reasoning` and `models.fast` are held to.",
    enforcedBy: "`test-model-defaults.ts`, `audit:capabilities`",
    check: (harness) => {
      const defaults = providerHost.profiles.get(harness)?.defaults
      if (!defaults) return missing("no profile loader")
      if (!defaults.work.length) return { done: true, reason: `no default model: ${defaults.none}` }
      return recordedCatalog(harness) ? done : missing("no recorded model catalog")
    },
  },
  {
    title: "Usage",
    what: "One field map in the vocabulary, on `inclusiveTokens` or `exclusiveTokens`, used by the live decoder, the history reader and the `usageHistory` scanner (`UsageScan.env` where the harness moves its store). An ACP harness whose window comes from its model list gives `modelWindow`, and its recorder keeps the `session/new` and `session/load` replies.",
    enforcedBy: "`test-session-usage.ts`, `test-harness-usage.ts`, `test-usage-declarations.ts`, `audit:capabilities`",
  },
  {
    title: "Decode pairs",
    what: "A recorder in `scripts/harness-decode-pairs.ts`, against the scripted model (`scripts/scripted-model.ts`) where the harness takes a base URL, else its own model on the person's sign-in; every scenario recorded with `--write`. Each live-vs-saved difference that stays has its reason in `pair.json`. The contract's `REQUIRED` entries read these.",
    enforcedBy: "`test-decode-pairs.ts`, `test-harness-usage.ts`",
    check: (harness) => existsSync(join(FIXTURE_ROOT, harness, PAIRS_FOLDER)) && readdirSync(join(FIXTURE_ROOT, harness, PAIRS_FOLDER)).length ? done : missing("no recorded pairs"),
  },
  {
    title: "Concepts checked against the build",
    what: "An entry in `scripts/harness-self-report.ts`, then `npm run harness:self-report -- <harness>` and `npm run harness:concepts`.",
    enforcedBy: "`test-harness-concepts.ts`",
    check: (harness) => existsSync(join(import.meta.dirname, "fixtures", "native-vocabulary", `${harness}-concepts.json`)) ? done : missing("no concepts fixture"),
  },
  {
    title: "Native tool definitions",
    what: "`npm run harness:native-tools -- <harness>` records the tools the harness defines, per version, or `NO_SOURCE` in `scripts/native-tools.ts` says why they can't be recorded.",
    enforcedBy: "`test-native-tools.ts`",
    check: (harness) => storedDefinitions(harness).length ? done
      : NO_SOURCE.has(harness) ? { done: true, reason: `not recorded: ${NO_SOURCE.get(harness)}` } : missing("no recorded tool definitions"),
  },
  {
    title: "Versions",
    what: "`versions` on the `updates` source, in `<harness>/versions.ts`: `tested` (the build the session flows passed on, in one literal line the machine image reads), `oldest` proven, the vendor's feed, feature floors, and `interchangeable`, the span of builds proven to resume each other's sessions (`scripts/measure-cross-version.ts`). Installs and Update go to `tested`; a bundled runtime names its package.",
    enforcedBy: "`test-harness-definitions.ts` (every version record agrees with `tested`), `test-runtime-updates.ts`, `harness:doctor`",
    check: (harness) => {
      const versions = providerHost.updateSources.get(harness)?.versions
      if (!versions) return missing("no versions declared on its updates source")
      return { done: true, reason: `tested ${versions.tested}${versions.oldest ? `, oldest ${versions.oldest}` : ", no oldest proven"}${versions.bundled ? `, bundled ${versions.bundled.package}` : ""}` }
    },
  },
  {
    title: "Pinned build",
    what: "`updates.pinned` names the vendor's per-target archive of each release, and the environment that keeps Mako's copy from updating itself; `npx tsx scripts/pin-harness-builds.ts <harness>` writes `harness-builds.ts`, and its `--check` in `test:providers` holds it to `tested`. A harness that runs on an SDK Mako bundles has none. Its live driver's `available` reads Mako's copy; while that copy is missing the harness is still startable (`LiveDrivers.startable`), since its start fetches it first. A new Thread starts only through the live driver.",
    enforcedBy: "`pin-harness-builds.ts --check`, `test-own-harness-builds.ts`, `test-startable-before-copy.ts`",
    check: (harness) => {
      const updates = providerHost.updateSources.get(harness)
      if (updates?.pinned) return HARNESS_BUILDS.builds[harness]?.version === updates.versions?.tested ? done : missing("`harness-builds.ts` doesn't pin its tested version")
      return updates?.versions?.bundled ? { done: true, reason: `none: it runs on the bundled ${updates.versions.bundled.package}` } : missing("no `updates.pinned`")
    },
  },
  {
    title: "Cloud sign-in",
    what: "`cloudSignIn` on the account capability (`cloud-sign-in.ts`): `export` reads this Mac's sign-in with the refresh token withheld, `install`/`remove` place it where the harness reads it on Linux, `chain` and `mirror` for a rotating one, `unshared` for what stays. Key-taking harnesses wrap their capability in `withApiKeyAccounts`. The machine image installs `tested`.",
    enforcedBy: "`test-cloud-sign-ins.ts` (each adapter's round trip and the sync), `test-harness-definitions.ts` (this step), the machine image's build (every harness installed at `tested`)",
    check: (harness) => {
      if (!providerHost.accountCapabilities.get(harness)?.cloudSignIn) return missing("no cloudSignIn on its account capability")
      const versions = join(import.meta.dirname, "..", "packages", "host", "src", "harnesses", harness, "versions.ts")
      if (!existsSync(versions)) return missing(`no ${harness}/versions.ts for the machine image's record`)
      if ([...readFileSync(versions, "utf8").matchAll(/^\s*tested:\s*"([^"]+)",?\s*$/gm)].length !== 1) return missing(`${harness}/versions.ts doesn't name tested in one literal line`)
      return done
    },
  },
  {
    title: "Runs in the cloud",
    what: "`cloud` on the definition: `cloudAvailable(via, verified)` once its build is in the machine image (the step before), its sign-in reaches a machine, and a session there was proven, naming the run; else `cloudMakoLacks(reason)` (or `cloudHarnessLacks`) with what's missing. Every cloud place reads it and nothing else: a cloud start, a move or continue, Bring them, a Fin placed or moved there, a fallback and an automation's cloud run take only a harness that says available, and refuse one that doesn't with its reason and the nearest harness that does. The expectation is available: unavailable is a gap to close, listed below until it is.",
    enforcedBy: "the types, `installHarness` (available needs a tested build and `cloudSignIn`), `test-harness-definitions.ts`, `test-cloud-placement.ts`",
    check: (harness) => {
      const cloud = providerHost.harnesses.get(harness)?.cloud
      if (!cloud) return missing("no cloud declaration")
      return cloud.kind === "available" ? done : { done: true, gap: true, reason: `gap to close: ${cloud.reason}` }
    },
  },
  {
    title: "Headless CLI from a shell",
    what: "Its CLI's headless form (`claude -p`, `codex exec`, `agy -p`) in `AGENT_CLIS` (`packages/host/src/contracts/native-calls.ts`), with the harness `agents_start` takes, so a Fin running it from its shell is pointed at `agents_start` instead of starting an agent nobody can see, steer or stop.",
    enforcedBy: "`test-native-calls.ts`, `test-harness-definitions.ts` (this step)",
    check: (harness) => [...AGENT_CLIS.values()].some((cli) => cli.harness === harness) ? done : missing("no row in AGENT_CLIS"),
  },
  {
    title: "Failure stand-in",
    what: "A stand-in in `scripts/fixtures/native-failure-agent.mjs` that speaks enough of its protocol for setup, so its driver is tested against a process that dies.",
    enforcedBy: "`test:execution-ownership` (`test-native-failures.mjs` fails for a harness without one)",
  },
  {
    title: "Development desk",
    what: "Its modes and plan approval in `src/dev/mock-bridge.ts` (`MOCK_MODES`, `MOCK_PLAN_APPROVALS`), copied from the real wire, so `?mock` shows what the harness shows.",
    enforcedBy: "review",
  },
  {
    title: "Session flows",
    what: "`MAKO_REAL_MODELS=1 npm run test:session-flows -- <harness>`, run by the person (it signs in as them; agents never set it, `docs/development.md`), passes every flow its declarations call for on the real CLI (a declared capability runs its flow), and `--record` then `--continue` passes.",
    enforcedBy: "`test:session-flows`, `test:seventh-harness`",
  },
  {
    title: "A real planning turn",
    what: "One planning turn on the real CLI with `npm run probe:plan-turn`, then a review of the fixtures it records.",
    enforcedBy: "review",
  },
  {
    title: "Conformance",
    what: "`npm run test:harness-conformance`: a silent peer names its stalled step, a whole-file write goes through the publisher, process trees are charged apart, and where the CLI is installed, cancel, the heap and a steer behave as `docs/harness-conformance.md` says.",
    enforcedBy: "`test:harness-conformance`",
  },
  {
    title: "Opening saved history",
    what: "A baseline for its reader opening its largest kept pair (`npm run perf:decoders -- --update`).",
    enforcedBy: "`test:performance` (`perf:decoders`)",
    check: (harness) => decoderBaselines.includes(`${harness}/saved open`) ? done : missing("no saved-history baseline"),
  },
]

const label = (harness: string) => harnessLabel(providerHost, harness)
const cell = (text: string) => text.replaceAll("|", "\\|")

function familyCell(harness: string, family: HarnessFamily): string {
  const absent = providerHost.harnesses.get(harness)?.absent[family]
  return !absent ? "yes" : absent.absent === "mako" ? "**gap**" : "none"
}

function capabilityCell(capability: Capability | undefined): string {
  if (!capability) return "?"
  if (capability.state === "absent") return capability.by === "mako" ? "**gap**" : "none"
  return capability.state === "default" ? "default" : capability.state === "no-op" ? "no-op" : "yes"
}

/** Where one of a harness's own features stands in Mako, in a table cell. */
export function uniqueCell({ mako }: UniqueCapability): string {
  if (mako.state === "implemented") return `tool rows: ${mako.tools.map((tool) => `\`${tool}\``).join(", ")}`
  if (mako.state === "default") return `the harness's own: ${mako.reason}`
  if (mako.state === "no-op") return `nothing to show: ${mako.reason}`
  return `**Mako gap**: ${mako.reason}`
}

/** One harness's form of a shared feature and whose implementation Mako runs, in a table cell. */
export function featureCell({ native, mako }: HarnessFeature): string {
  const own = native?.name
  if (mako.state === "implemented") return mako.through === "mako" ? (own ? `Mako's (its own: ${own})` : "Mako's") : `**${own}**`
  if (mako.state === "default") return `${own ?? "its own"}, by default`
  if (mako.state === "no-op") return `${own ?? "its own"}, unused`
  if (mako.by === "mako") return own ? `${own}: Mako gap` : "Mako gap"
  return own ? `none here (${own})` : "none"
}

function stepCell(step: Step, harness: string): string {
  const result = step.check?.(harness)
  if (!result) return "–"
  return result.done ? (result.gap ? "**gap**" : result.reason ? "declared" : "yes") : `**missing**: ${result.missing}`
}

/** Every checked step a harness misses. */
export function missingSteps(harness: string): string[] {
  return BUILD_STEPS.flatMap((step) => {
    const result = step.check?.(harness)
    return result && !result.done ? [`${step.title}: ${result.missing}`] : []
  })
}

export async function renderHarnessChecklist(): Promise<string> {
  const harnesses = providerHost.harnesses.list().map(({ provider }) => provider)
  const header = (first: string[]) => [`| ${[...first, ...harnesses.map(label)].join(" | ")} |`, `|${[...first, ...harnesses].map(() => " --- |").join("")}`]
  const proofs = new Map(await Promise.all(harnesses.map(async (harness) => [harness, await contractProofs(harness, providerHost)] as const)))
  const contract = (key: ContractKey, harness: string) => {
    const record = providerHost.harnesses.get(harness)
    if (!record) return "?"
    // A harness the cloud doesn't take is a gap whoever lacks it: every harness is expected to run there.
    const standing = record.contract[key]
    return key === "cloud" && standing.state === "absent" ? "**gap**" : contractCell(standing, proofs.get(harness)?.[key])
  }
  // SAFETY: HARNESS_FAMILIES satisfies a record over exactly the HarnessFamily keys.
  const families = Object.keys(HARNESS_FAMILIES) as HarnessFamily[]
  // SAFETY: CONTRACT_AREAS is the record ContractArea is the keys of.
  const areas = Object.keys(CONTRACT_AREAS) as ContractArea[]
  return [
    "<!-- Generated by `npm run harness:checklist` from the harness definition, the harness contract and scripts/harness-checklist.ts. Do not edit. -->",
    "",
    "# Adding a harness",
    "",
    "A harness is one definition (`HarnessDefinition`, `packages/host/src/harnesses/harness-definition.ts`). Every capability Mako asks of a harness is an entry of the harness contract (`HARNESS_CONTRACT`, `packages/host/src/harnesses/harness-contract.ts`), declared in one place on the definition: implemented, with how, or absent, with why. `installHarness` refuses a definition that leaves an entry without words, and `scripts/test-harness-definitions.ts` fails when an installed harness declares what its own recordings and tests don't prove, or a lack its recordings contradict, or this page is behind the code.",
    "",
    "## Build it in this order",
    "",
    ...BUILD_STEPS.map((step, index) => `${index + 1}. **${step.title}.** ${step.what} Enforced by ${step.enforcedBy}.`),
    "",
    "Where each installed harness stands on the steps a check can read (a dash: only the enforcing test can tell):",
    "",
    ...header(["Step"]),
    ...BUILD_STEPS.filter((step) => step.check).map((step) => `| ${step.title} | ${harnesses.map((harness) => cell(stepCell(step, harness))).join(" | ")} |`),
    "",
    ...BUILD_STEPS.flatMap((step) => harnesses.flatMap((harness) => {
      const result = step.check?.(harness)
      return result?.done && result.reason ? [`- ${label(harness)}, ${step.title.toLowerCase()}: ${result.reason}`] : []
    })),
    "",
    "## The contract",
    "",
    "Each entry: what it asks, the field that declares it, and what proves it on the real build. A cell is **proven** when the harness's own recordings, decode pairs or tests show it (`scripts/harness-contract-proofs.ts`), **declared** when only its declaration says so, **default** when Mako's fallback or the harness's own behaviour stands in (with what that loses, in the declaration), **none** when the harness has no such thing, and **gap** when it has one Mako doesn't drive yet. `npm run harness:doctor -- <harness>` prints every declaration's words.",
    "",
    ...areas.flatMap((area) => [
      `### ${CONTRACT_AREAS[area]}`,
      "",
      ...header(["Entry", "Asks", "Declared in", "Proven by"]),
      ...CONTRACT_KEYS.filter((key) => HARNESS_CONTRACT[key].area === area).map((key) => {
        const entry = HARNESS_CONTRACT[key]
        return `| ${entry.label} | ${cell(entry.asks)} | ${cell(entry.declared)} | ${cell(entry.proof)} | ${harnesses.map((harness) => contract(key, harness)).join(" | ")} |`
      }),
      "",
    ]),
    "## Families",
    "",
    "The definition's capability families, each registered with the host. `lacks(reason)`: the harness has none; `notBuilt(reason)`: a gap.",
    "",
    ...header(["Family", "What it is"]),
    ...families.map((family) => `| \`${family}\` | ${cell(HARNESS_FAMILIES[family])} | ${harnesses.map((harness) => familyCell(harness, family)).join(" | ")} |`),
    "",
    "## Usage",
    "",
    "Every field of the definition's `usage`: `implemented(where)`, `harnessLacks(reason)` or `makoLacks(reason)`; after compaction, `byDefault(reason)` when the meter waits for the next reply. `test-usage-declarations.ts` replays every recording and fails on a reading a declaration rules out, or a declared one no recording shows.",
    "",
    ...header(["Reading"]),
    ...HARNESS_USAGE_KEYS.map((key) => `| ${HARNESS_USAGE_LABELS[key]} | ${harnesses.map((harness) => capabilityCell(providerHost.harnesses.get(harness)?.usage[key])).join(" | ")} |`),
    "",
    "## Shared features",
    "",
    "Features more than one harness has, under Mako's one name (`HARNESS_FEATURES`, `packages/host/src/contracts/harness-features.ts`). Declare each in `features`: `native(name, where)` for the harness's own form; `shownAs(via)` shows it, `TOOL_ROWS` shows its tool rows, `makosOwn(note?)` runs Mako's own, `byDefault(reason)` leaves it to the harness, `makoLacks(reason)` is a gap, `harnessLacks(reason)` none. Bold is the harness's own, shown in Mako; \"Mako's\" runs Mako's own.",
    "",
    ...header(["Feature", "Mako's own"]),
    ...HARNESS_FEATURE_KEYS.map((key) => {
      const info: { name: string; is: string; mako?: string } = HARNESS_FEATURES[key]
      const cells = harnesses.map((harness) => {
        const feature = providerHost.harnesses.get(harness)?.features[key]
        return feature ? cell(featureCell(feature)) : "?"
      })
      return `| ${info.name} | ${cell(info.mako ?? "–")} | ${cells.join(" | ")} |`
    }),
    "",
    "## Only this harness",
    "",
    `What no other harness has, in \`unique\`: its name, what carries it natively, and where it stands: \`shownInTools(names)\`, \`byDefault(reason)\`, \`noOp(reason)\` or \`makoLacks(reason)\`. A shared feature, contract entry or usage field isn't listed here. An artifact preview names its files (\`artifactPreview\`: ${cell(DECLARATION_SHOWS.artifacts).toLowerCase()}).`,
    "",
    "| Harness | Feature | Native | In Mako |",
    "| --- | --- | --- | --- |",
    ...harnesses.flatMap((harness) => (providerHost.harnesses.get(harness)?.unique ?? []).map((feature) =>
      `| ${label(harness)} | ${feature.name} | ${cell(feature.native)} | ${cell(uniqueCell(feature))} |`)),
    "",
  ].join("\n")
}

if (import.meta.filename === process.argv[1]) {
  const rendered = await renderHarnessChecklist()
  if (process.argv.includes("--check")) {
    if (!existsSync(GENERATED_PATH) || readFileSync(GENERATED_PATH, "utf8") !== rendered) {
      console.error("docs/adding-a-harness.md is behind the code. Run: npm run harness:checklist")
      process.exit(1)
    }
    console.log("Harness checklist: the page matches the code")
  } else {
    writeFileSync(GENERATED_PATH, rendered)
    console.log(`Wrote ${GENERATED_PATH}`)
  }
}
