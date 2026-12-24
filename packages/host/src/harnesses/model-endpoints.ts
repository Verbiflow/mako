import { antigravityModelEndpoint } from "./antigravity/model-endpoint.js"
import { claudeModelEndpoint } from "./claude/model-endpoint.js"
import { codexModelEndpoint } from "./codex/model-endpoint.js"
import { cursorModelEndpoint } from "./cursor/model-endpoint.js"
import { devinModelEndpoint } from "./devin/model-endpoint.js"
import { grokModelEndpoint } from "./grok/model-endpoint.js"
import { openCodeModelEndpoint } from "./opencode/model-endpoint.js"
import type { ModelEndpoint } from "./sealed-launch.js"

/**
 * Where each harness Mako installs reads its model (`HarnessDefinition.modelEndpoint`), by harness, for a script's
 * launch guard to read the one way the host does. It loads the readers alone, not the harnesses; the guard loads it
 * only once a launch is a harness's. `scripts/test-real-model-guard.ts` checks it names every installed harness.
 */
export const HARNESS_MODEL_ENDPOINTS: ReadonlyMap<string, ModelEndpoint> = new Map([
  ["claude", claudeModelEndpoint],
  ["codex", codexModelEndpoint],
  ["grok", grokModelEndpoint],
  ["opencode", openCodeModelEndpoint],
  ["devin", devinModelEndpoint],
  ["antigravity", antigravityModelEndpoint],
  ["cursor", cursorModelEndpoint],
])
