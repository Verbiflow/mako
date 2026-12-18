/** What Claude Code's trace reads and can't show: its declaration's words, apart from the reader, which loads when a trace is asked for. */

export const CLAUDE_MODEL_TRACE_UNKNOWABLE = [
  "The messages of each request are counted, not shown: the transcript names them by hash, and the turn's own records stand for them.",
  "Thinking the model did is kept only as Claude Code shows it, so its signature, not its words, may be all there is.",
] as const

export const CLAUDE_MODEL_TRACE_VIA = "Claude Code's transcript: its request records (`api-request-shape` and `api-request`, 2.1.3xx on), `compact_boundary`, and its `user` and `assistant` records."
