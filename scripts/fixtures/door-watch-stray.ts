// A suite whose window code writes around the door, built and run as test:prompt-delivery is
// (test-door-watch-bundled.ts): its watch is told nothing comes through the door, so the window's own write of a
// snapshot (`applyLiveSnapshot`) is a stray its process must fail on.
import { applyLiveSnapshot } from "../../src/state/live-recovery"
import { acpStore } from "../../src/state/acp-state"
import { failAroundTheDoor } from "../live-door-watch"

failAroundTheDoor(acpStore, () => false)
const id = "33333333-3333-4333-8333-333333333333"
acpStore.set({ activeKey: id })
applyLiveSnapshot({
  session: { id, harness: "claude", cwd: "/disposable", connection: "connected", status: "ready", modes: [], currentMode: null, configOptions: [] },
  revision: 1,
  createdAt: 1,
  base: null,
  blocks: [],
  requests: [],
  permissions: [],
})
