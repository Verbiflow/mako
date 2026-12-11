/** What OpenCode's trace reads and can't show: its declaration's words, apart from the reader, which loads when a trace is asked for. */

export const OPENCODE_MODEL_TRACE_UNKNOWABLE = [
  "Each response's usage and stop reason: the plugin records a request before the model answers, and OpenCode keeps the answer in its session, as the transcript shows it.",
  "The earlier messages of each request: the record counts them and keeps the words since the model's last answer.",
  "The tools' input schemas: the record keeps each tool's name and description.",
  "A turn run before Mako recorded OpenCode's requests, or outside Mako.",
] as const

export const OPENCODE_MODEL_TRACE_VIA = "Mako's OpenCode plugin, which records each request OpenCode prepares for its model through its `context` and `compaction` session hooks (2.4.4 on), one file a session in a private folder on this computer."
