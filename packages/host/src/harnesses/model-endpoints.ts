import { antigravityModelEndpoint } from "./antigravity/model-endpoint.js"
import { claudeModelEndpoint } from "./claude/model-endpoint.js"
import { codexModelEndpoint } from "./codex/model-endpoint.js"
import { cursorModelEndpoint } from "./cursor/model-endpoint.js"
import { devinModelEndpoint } from "./devin/model-endpoint.js"
import { grokModelEndpoint } from "./grok/model-endpoint.js"
import { openCodeModelEndpoint } from "./opencode/model-endpoint.js"
import { isHarnessId, type HarnessId } from "./harness-list.js"
import type { ModelEndpoint } from "./sealed-launch.js"

/**
 * Where each harness Mako ships (`HARNESSES`) reads its model (`HarnessDefinition.modelEndpoint`), by its id, for a
 * script's launch guard to read the one way the host does. Keyed by `HarnessId`, so a harness that joins the list
 * can't be left out of it. It loads the readers alone, not the harnesses; the guard loads it only once a launch is a
 * harness's.
 */
export const HARNESS_MODEL_ENDPOINTS = {
  claude: claudeModelEndpoint,
  codex: codexModelEndpoint,
  cursor: cursorModelEndpoint,
  opencode: openCodeModelEndpoint,
  grok: grokModelEndpoint,
  devin: devinModelEndpoint,
  antigravity: antigravityModelEndpoint,
} satisfies Readonly<Record<HarnessId, ModelEndpoint>>

/** Where `provider` reads its model, or undefined for one Mako doesn't ship. */
export function modelEndpointOf(provider: string): ModelEndpoint | undefined {
  return isHarnessId(provider) ? HARNESS_MODEL_ENDPOINTS[provider] : undefined
}
