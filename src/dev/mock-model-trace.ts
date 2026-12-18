import type { ModelTraceAnswer } from "@mako/host/contracts/model-trace"

/** The mock desk's "what the model saw" for a Claude or Codex conversation: a turn's shape with every part filled. */
export function mockModelTrace(harness: string | undefined, words: string): ModelTraceAnswer {
  if (harness !== "claude" && harness !== "codex")
    return { kind: "unavailable", reason: "ACP carries the prompt Mako sent, the agent's replies and a usage reading; it never shows the request the agent built for its model.", unknowable: ["The system prompt the agent sent its model, and where Mako's instructions sit in it."] }
  const claude = harness === "claude"
  return {
    kind: "trace",
    trace: {
      harness,
      source: claude ? "Claude Code's transcript, /Users/someone/.claude/projects/-Users-someone-app/mock.jsonl" : "Codex's rollout, /Users/someone/.codex/sessions/2026/12/11/rollout-mock.jsonl",
      layers: [
        { by: "harness", label: claude ? "System block 1" : "Base instructions", slot: "system", text: claude ? "You are Claude Code, Anthropic's official CLI for Claude." : "You are Codex, a coding agent." },
        { by: "mako", label: claude ? "Mako's routes block" : "Mako's entry mako_01", slot: claude ? "system" : "developer", text: "Prefer Mako's tool for this Thread: the person sees its work, it carries on in the cloud, and it keeps their device approvals." },
        { by: "person", label: "The project's AGENTS.md", slot: "message", text: "Run the tests before you hand off." },
        { by: "tools", label: "3 tools", slot: "tools", text: "Bash\nRead\nEdit" },
      ],
      delivered: [
        { kind: "prompt", note: "<mako-local-control>\nThis Thread's own values: ports 3000-3009.\n</mako-local-control>", words },
        { kind: "steer", words: "Use the smaller fixture." },
      ],
      compactions: [{ trigger: "auto", tokensBefore: 168_000, tokensAfter: 21_000, summary: "The person asked for a failing test to be fixed; the cause was a stale fixture.", tailKept: 4 }],
      truncations: [{ what: "A tool's output", detail: "Too large to send whole: the harness saved it to a file and the model read its first part." }],
      responses: [{ model: claude ? "claude-opus-5-5" : "gpt-6", id: "msg_mock", stop: "end_turn", usage: { input: 12_400, output: 380, cacheRead: 11_900 }, details: [["messages in the request", "42"], ["effort", "high"]] }],
      unknowable: ["The messages of each request are counted, not shown."],
    },
  }
}
