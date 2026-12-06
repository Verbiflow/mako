import { ANTIGRAVITY_VOCABULARY } from "./antigravity.js"
import { CLAUDE_VOCABULARY } from "./claude.js"
import { CODEX_VOCABULARY } from "./codex.js"
import { CURSOR_VOCABULARY } from "./cursor.js"
import { DEVIN_VOCABULARY } from "./devin.js"
import { GROK_VOCABULARY } from "./grok.js"
import { OPENCODE_VOCABULARY } from "./opencode.js"
import type { HarnessVocabulary } from "./vocabulary.js"
import { DIRECT_MESSAGES, SETUP_NOTICES, type StreamDifference } from "../stream-merge.js"

export type { ConceptAbsent, ConceptPath, HarnessConcepts, HarnessVocabulary, InstructionReading, NativeTool, McpNaming } from "./vocabulary.js"
export { ANTIGRAVITY_VOCABULARY, CLAUDE_VOCABULARY, CODEX_VOCABULARY, CURSOR_VOCABULARY, DEVIN_VOCABULARY, GROK_VOCABULARY, OPENCODE_VOCABULARY }
export { exclusiveTokens, inclusiveTokens, tokenCount, tokenSum, type HarnessTokens, type ReportedTokens } from "./tokens.js"
export { CLAUDE_ATTACHMENT_TYPES, CLAUDE_HOOK_EVENTS, CLAUDE_RECORD_TYPES, CLAUDE_SYSTEM_SUBTYPES, claudeHourCacheWrites, claudeTaskCause, claudeTaskMarker, claudeTaskReadsOutput, claudeTaskTurn, claudeTokens, ClaudeUsage, parseClaudeTaskNotification, type ClaudeTaskNotification } from "./claude.js"
export { CODEX_EVENTS, CODEX_EXTENSIONS, CODEX_RESPONSE_ITEMS, CODEX_RETIRED_RESPONSE_ITEMS, CODEX_ROLLOUT_ITEMS, CODEX_TURN_ITEMS, codexRecordReading, CodexRolloutUsage, codexTokens, CodexWireUsage, type CodexRecordReading, type CodexTokenUsage } from "./codex.js"
export {
  DEVIN_ACP_HOOKS, DEVIN_AGENT_STARTS, DEVIN_QUESTION_TOOLS, DEVIN_TOOL_READING, DevinCallMetrics, devinCompactionRecord, DevinStoredCall, devinStoredBill, devinStoredTokens, DevinUsageMeta, devinUsageReading,
  type DevinBilled, type DevinUsageReading,
} from "./devin.js"
export {
  backgroundReminderTurn, GROK_ACP_HOOKS, GROK_TICKS_PER_USD, GrokCallUsage, grokCallTokens, grokCommandFailed, grokCost, grokPlanId, grokProposedPlan,
  GrokSpend, GrokSubagentFinished, GrokSubagentSpawned, grokSubagentTurn, GrokTaskSnapshot, grokTaskTurn, GrokToolMeta, grokTokens, grokToolName,
  GrokTurnUsage, grokUnrecorded, GROK_UPDATES, grokUpdateReading, grokLineMillis, grokTurnsBetween, type GrokTurnRecord, grokWakingChild, GrokWokenSpend,
} from "./grok.js"
export { CURSOR_MESSAGE_PARTS } from "./cursor.js"
export { agyArtifact, agyCommandOutput, agyMcpName, agyPlanEntries, agyProxiedCall, AgySteps, ANTIGRAVITY_ACP_HOOKS } from "./antigravity.js"
export { OPENCODE_ASSISTANT_CONTENT, OPENCODE_LEGACY_PARTS, OPENCODE_MESSAGES, OpenCodeSavedTokens, openCodeTokens, OpenCodeTokens } from "./opencode.js"
export { planFeedbackMessage, planFeedbackOf } from "./plan-feedback.js"

/** Every harness's declaration. A harness without one gets the names all of these share. */
export const VOCABULARIES: readonly HarnessVocabulary[] = [
  CLAUDE_VOCABULARY, CODEX_VOCABULARY, CURSOR_VOCABULARY, OPENCODE_VOCABULARY, GROK_VOCABULARY, DEVIN_VOCABULARY, ANTIGRAVITY_VOCABULARY,
]

/** What `harness`'s live transport and record each hold alone (`HarnessStorage.stream`); a harness without a declaration, its setup notices. */
export function streamDifferences(harness: string): readonly StreamDifference[] {
  return VOCABULARIES.find((vocabulary) => vocabulary.harness === harness)?.storage.stream ?? [SETUP_NOTICES, DIRECT_MESSAGES]
}
