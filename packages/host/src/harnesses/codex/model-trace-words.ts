/** What Codex's trace reads and can't show: its declaration's words, apart from the reader, which loads when a trace is asked for. */

export const CODEX_MODEL_TRACE_UNKNOWABLE = [
  "A compaction's summary: Codex compacts on OpenAI's side and keeps the summary encrypted, so only what it kept word for word can be counted.",
  "The tools' descriptions and schemas: the rollout names each tool, not what the model was told of it.",
] as const

export const CODEX_MODEL_TRACE_VIA = "Codex's rollout: `session_meta`'s base instructions, its `response_item` developer, tool and user items, `turn_context`, `token_usage_record` and `compacted`."
