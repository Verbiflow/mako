import type { CloudTurnOn, TurnOnAgent } from "@mako/host/contracts/cloud-turn-on"

const PROJECT = "/Users/you/mako"
const REPOSITORY = "https://github.com/acme/mako"
const OTHERS = [
  { folder: "/Users/you/api", repository: "https://github.com/acme/api" },
  { folder: "/Users/you/site", repository: "https://github.com/acme/site" },
]

/**
 * Turning the cloud on, for `?mock&cloud=signed-in`: with `invited` it's on, every step done, so a desk looked at for
 * something else shows no line; without, the account waits for its invite. The surface's other states are rendered
 * from turn-ons of their own in `scripts/test-cloud-turn-on-card.tsx`.
 */
export function mockCloudTurnOn(entitled: () => boolean) {
  const since = Date.now()
  const at = (seconds: number) => since + seconds * 1_000
  const agents: TurnOnAgent[] = ["claude", "codex", "grok"].map((harness) => ({ harness, state: "in-cloud" }))
  const ready = () => ({ state: "ready" as const, madeAt: new Date().toISOString() })
  const on: CloudTurnOn = {
    phase: "on",
    since,
    readyAt: at(2.4),
    onAt: at(83),
    steps: [
      { id: "account", state: "done", connection: "connected", at: since },
      { id: "plan", state: "done", at: since },
      { id: "agents", state: "done", sharing: true, agents, at: at(2.4) },
      { id: "projects", state: "done", projects: [{ folder: PROJECT, repository: REPOSITORY, base: ready() }, ...OTHERS.map((project) => ({ ...project, base: ready() }))], at: at(11.2) },
      { id: "history", state: "done", threads: 117, inCloud: 117, today: { threads: 11, inCloud: 11 }, paused: false, failures: 0, correlationIds: [], at: at(41) },
      { id: "thread", state: "done", at: at(83) },
    ],
  }
  const waiting: CloudTurnOn = {
    phase: "no-cloud",
    steps: [
      { id: "account", state: "done", connection: "connected" },
      { id: "plan", state: "yours", fix: "check-plan" },
      { id: "agents", state: "later", sharing: true, agents: [] },
      { id: "projects", state: "later", projects: [] },
      { id: "history", state: "later", threads: 0, inCloud: 0, today: { threads: 0, inCloud: 0 }, paused: false, failures: 0, correlationIds: [] },
      { id: "thread", state: "later" },
    ],
  }
  const current = () => (entitled() ? on : waiting)
  return {
    cloudTurnOn: async () => current(),
    cloudTurnOnCheck: async () => current(),
    cloudTurnOnRetryBases: async () => current(),
  }
}
