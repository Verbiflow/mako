import type { ProviderAcpSource } from "@mako/host/harnesses/acp-source"
import type { NativeResume, ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import type { LayerCapabilities } from "@mako/host/contracts/mako-layer"

const FIXTURE = "Injected driver fixture"
const none = { kind: "unavailable", reason: FIXTURE } as const

type Capabilities = Pick<ProviderLiveDriver, "resume" | "fork" | "steering" | "questions" | "nativeAgents" | "nativeRouting" | "modelRoutes" | "contextBreakdown" | "modelTrace" | "compaction" | "modeSwitching" | "goals" | "sideQuestions" | "promptSuggestions" | "sessionTitle" | "review" | "layer" | "accountContinuation" | "attachments" | "startPrefetch">

/** A fake harness's adapter that takes nothing of the Mako layer natively. */
export const noLayer: LayerCapabilities = {
  instructions: { kind: "fallback", via: "prompt-note", loses: FIXTURE },
  toolServing: { kind: "fallback", via: "http-mcp", loses: FIXTURE },
  environment: { kind: "absent", reason: FIXTURE },
  removal: { kind: "absent", reason: FIXTURE },
  interception: { kind: "absent", reason: FIXTURE },
  subagents: { kind: "absent", reason: FIXTURE },
  hooks: { kind: "absent", reason: FIXTURE },
  // Reads every project file itself, so Mako hands it none.
  projectInstructions: { reads: { files: ["AGENTS.md", "CLAUDE.md"], rules: [], user: [], order: FIXTURE, walk: "filesystem", below: "eager", imports: "every-file" }, via: "block" },
  personSetup: "kept",
}

/** A fake driver's layer that leaves Mako's words nothing to carry for it (`carriedBlocks`): its calls answered as they're made. */
const quietLayer: LayerCapabilities = { ...noLayer, interception: { kind: "native", via: "client-hook", how: FIXTURE, inUse: false } }

/** A fake driver that declares none of the live capabilities; spread it first and override what the test drives. Goals fall to Mako's loop, as for any harness without its own. */
export const noCapabilities: Capabilities = {
  resume: none,
  fork: none,
  steering: none,
  questions: none,
  nativeAgents: none,
  nativeRouting: { kind: "instructions", reason: FIXTURE },
  modelRoutes: { kind: "absent", reason: FIXTURE },
  contextBreakdown: none,
  modelTrace: { ...none, unknowable: [FIXTURE] },
  compaction: none,
  modeSwitching: { kind: "single", reason: FIXTURE },
  goals: { kind: "mako", reason: FIXTURE },
  sideQuestions: none,
  promptSuggestions: none,
  sessionTitle: none,
  review: { kind: "mako", reason: FIXTURE },
  layer: quietLayer,
  accountContinuation: { kind: "handoff", reason: FIXTURE },
  attachments: { images: none, files: none },
  startPrefetch: { via: FIXTURE, files: async () => [], run: async () => false },
}

/** The same for a fake ACP source, whose subagents, steering and resume carry their wire hooks. */
export const noAcpCapabilities: Pick<ProviderAcpSource, "resume" | "fork" | "steering" | "questions" | "agents" | "nativeRouting" | "layer" | "modelRoutes" | "compaction" | "goals" | "sideQuestions" | "promptSuggestions" | "review" | "accountContinuation" | "attachments"> = {
  resume: none,
  fork: none,
  steering: none,
  questions: none,
  agents: none,
  nativeRouting: { kind: "instructions", reason: FIXTURE },
  layer: noLayer,
  modelRoutes: { kind: "absent", reason: FIXTURE },
  compaction: none,
  goals: { kind: "mako", reason: FIXTURE },
  sideQuestions: none,
  promptSuggestions: none,
  review: { kind: "mako", reason: FIXTURE },
  accountContinuation: { kind: "handoff", reason: FIXTURE },
  attachments: { images: none, files: none },
}

/**
 * A fake driver's native resume. Without hooks it reopens sessions with no
 * evidence: inspection finds none and there is no checkpoint, as a host
 * reading a store it can't see would.
 */
export function fixtureResume(hooks: Partial<Omit<Extract<NativeResume, { kind: "native" }>, "kind">> = {}): NativeResume {
  return {
    kind: "native",
    via: FIXTURE,
    wake: FIXTURE,
    checkpoint: async () => undefined,
    inspect: async () => ({ kind: "unavailable", reason: FIXTURE }),
    ...hooks,
  }
}
