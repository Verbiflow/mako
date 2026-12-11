/** What Devin's trace reads and can't show: its declaration's words, apart from the reader, which loads when a trace is asked for. */

export const DEVIN_MODEL_TRACE_UNKNOWABLE = [
  "The tools and their schemas: Devin's store keeps the conversation's messages, not each request's tool list.",
  "Each request's parameters (its token limit, its thinking): Devin's service builds the request from the messages.",
] as const

export const DEVIN_MODEL_TRACE_VIA = "Devin's CLI store (`sessions.db`): the session's main chain of messages, each compaction's earlier chain read before it (`summarized_from`), with the system messages it carried, the person's words, each compaction's summary and each answer's model, request id, finish reason and usage."
