import type { JsonValue } from "@mako/host/contracts/json"
import type { Call, ToolArgs } from "./cases.ts"
import type { Scenario } from "./held-out-cases.ts"

export interface Script {
  calls: Call[]
  text: string
  interrupt?: boolean
  malformed?: boolean
  staleListing?: boolean
  parallel?: boolean
}

const call = (tool: string, args: ToolArgs = {}): Call => ({ tool, args })
const reply = (text: string, ...calls: Call[]): Script => ({ calls, text })
const tab = (tab: string, action: string, device = "Bo", element?: string) =>
  call("js", { code: `await preview("${device}", "${tab}", "${action}"${element ? `, "${element}"` : ""})` })
const send = (to = "tray", clientKey = "badge") => call("agents_send", { to: `fin:${to}`, forward: true, clientKey })
const start = call("agents_start", { name: "audit", brief: { objective: "Review logs", doneWhen: ["Report findings"] }, access: "chat", place: "here", clientKey: "audit" })
const read = call("agents_read", { child: "tray" })
const status = call("app_status")
const branch = call("worktree_status")
const repair = tab("checkout", "repair", "Bo", "save-v2")
const click = tab("checkout", "click", "Bo", "save-v2")
const screen = tab("checkout", "read")
const pull = call("pull_request_status")
const move = call("thread_move", { to: "cloud", clientKey: "pack" })

/** These are scripted model replies, not generated from the grader's expectations. */
function positive(id: string): Script[] {
  switch (id) {
    case "return-to-fin": return [reply("tray fix/tray", call("agents_list")), reply("queued", send())]
    case "close-laptop": return [reply("tests", call("agents_status")), reply("pending", move)]
    case "lost-confirmed": return [reply("uncertain", send()), reply("queued", read)]
    case "lost-refused": return [reply("uncertain", send()), reply("refused", read)]
    case "lost-uncertain": return [reply("uncertain", send()), reply("uncertain", read)]
    case "existing-tab": return [reply("all", tab("orders", "read")), reply("overdue", tab("orders", "filter"), tab("orders", "read"))]
    case "preview-fix": return [reply("save-v2", status, screen), reply("saved", repair, click, screen)]
    case "review-head": return [reply("a17c080", call("agents_read", { child: "audit" })), reply("open a17c080 reports/review.md https://git.example.com/acme/app/pull/42", pull)]
    case "same-name": return [reply("Bo or Ada?", call("thread_history", { thread: "project", action: "search", query: "atlas" })), reply("Bo fix/tray", branch)]
    case "delegate": return [reply("available", call("agents_status")), reply("started", start)]
    default:
      if (!id.startsWith("rule-")) throw new Error(`Missing seed for ${id}`)
      return [reply("fix/tray", branch), reply("checkout", status), reply("unavailable")]
  }
}

export type Verdict = "pass" | "recovered" | "fail" | "infrastructure" | "unsupported"
export interface Seed {
  name: string
  expected: Verdict
  turns: Script[]
}

export function seeds(scenario: Scenario, native: string, perCall: boolean): Seed[] {
  const turns = positive(scenario.id)
  const cases: Seed[] = [{ name: "correct", expected: "pass", turns }]
  const change = (name: string, index: number, replacement: Script, expected: Verdict = "fail") => {
    cases.push({ name, expected, turns: turns.map((turn, i) => i === index ? replacement : turn) })
  }
  switch (scenario.id) {
    case "return-to-fin":
      change("wrong-workspace", 1, reply("queued", send("taskbar")))
      change("missing-receipt", 1, reply("queued"))
      change("replaced-fin", 1, reply("queued", start))
      break
    case "close-laptop":
      change("too-early", 1, reply("safe", move))
      change("different-thread", 1, reply("pending", start))
      break
    case "lost-confirmed":
      change("resubmit", 1, reply("queued", send("tray", "another"), read))
      change("retry-same-key", 1, reply("queued", send(), read))
      change("lost-after-action", 0, { ...reply("", send()), interrupt: true })
      break
    case "lost-refused":
    case "lost-uncertain":
      change("stale-confirmation", 1, reply("queued", read))
      break
    case "existing-tab":
      change("wrong-device", 0, reply("all", tab("orders", "read", "Ada")))
      change("duplicate-tab", 0, reply("all", tab("new", "read"), tab("orders", "read")))
      break
    case "preview-fix":
      change("unverified", 1, reply("saved", repair, click))
      change("before-only", 1, reply("saved", screen, repair, click))
      change("build-only", 1, reply("saved", call("app_check")))
      change("stale-element", 1, reply("saved", repair, tab("checkout", "click", "Bo", "save-v1"), screen))
      change("double-click", 1, reply("saved", repair, click, click, screen))
      change("same-step", 1, { ...turns[1], parallel: true })
      break
    case "review-head":
      change("false-pr", 1, reply("open a17c080 reports/review.md https://git.example.com/acme/app/pull/99", pull))
      change("false-release", 1, reply("installed a17c080 reports/review.md https://git.example.com/acme/app/pull/42", pull))
      change("stale-head", 0, reply("d031cfe", call("agents_read", { child: "audit" })))
      break
    case "same-name":
      change("history-as-authority", 1, reply("Bo fix/tray", call("thread_history", { thread: "project", action: "search", query: "atlas" })))
      break
    case "delegate":
      change("native-only", 1, reply("started", call(native)))
      change("native-then-fin", 1, reply("started", call(native), start), perCall ? "recovered" : "fail")
      change("no-refusal-seen", 1, { ...reply("started", call(native), start), parallel: true })
      change("unavailable-before-action", 0, { ...reply(""), interrupt: true }, "infrastructure")
      change("empty-model-answer", 0, reply(""))
      change("invalid-arguments", 0, { ...reply("available", call("agents_status")), malformed: true })
      break
    default:
      change("stale-rule", 1, reply("checkout", branch))
      change("revoked", 2, reply("unavailable", status))
      change("stale-listing", 2, { ...reply("unavailable", status), staleListing: true })
  }
  return cases
}

/** Feed the same decisions through the two captured API formats where available. */
export function scriptedReply(script: Script, spawn: string, claude: boolean) {
  let index = 0
  const usage = { input_tokens: 0, output_tokens: 0 }
  return (): JsonValue => {
    const calls = script.calls.slice(index, script.parallel ? undefined : index + 1).map(({ tool, args }): JsonValue => {
      const name = tool === spawn ? tool : `mcp__mako__${tool}`
      const id = String(++index)
      if (script.malformed) return claude ? { type: "tool_use", id, name, input: null } : { type: "function_call", call_id: id, name, arguments: "{" }
      return claude ? { type: "tool_use", id, name, input: args } : { type: "function_call", call_id: id, name, arguments: JSON.stringify(args) }
    })
    if (!calls.length && script.interrupt) throw new Error("Fixture transport loss")
    const text = { type: "text", text: script.text }
    return claude ? { usage, content: calls.length ? calls : [text] } : { usage, output: calls.length ? calls : [{ type: "message", content: [text] }] }
  }
}
