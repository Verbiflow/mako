import { antigravityRunsAs } from "./antigravity/runs-as.js"
import { claudeRunsAs } from "./claude/runs-as.js"
import { codexRunsAs } from "./codex/runs-as.js"
import { cursorRunsAs } from "./cursor/runs-as.js"
import { devinRunsAs } from "./devin/runs-as.js"
import { grokRunsAs } from "./grok/runs-as.js"
import { openCodeRunsAs } from "./opencode/runs-as.js"
import type { HarnessRunsAs } from "./sealed-launch.js"

/**
 * What each harness Mako installs (`harnessModules`) declares it runs as (`HarnessDefinition.runsAs`), by harness: data
 * only, which a script's launch guard reads without loading the rest of the host. `scripts/test-real-model-guard.ts`
 * checks it names every installed harness, each as its definition does.
 */
export const HARNESS_RUNS_AS: ReadonlyMap<string, HarnessRunsAs> = new Map([
  ["claude", claudeRunsAs],
  ["codex", codexRunsAs],
  ["grok", grokRunsAs],
  ["opencode", openCodeRunsAs],
  ["devin", devinRunsAs],
  ["antigravity", antigravityRunsAs],
  ["cursor", cursorRunsAs],
])
