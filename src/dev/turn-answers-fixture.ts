import type { LiveRequest, LiveSnapshot } from "@/lib/types"
import type { JsonValue } from "@mako/host/contracts/json"

/**
 * Six settled turns whose answer the old fold hid, one per case `stretchAnswer` keeps in view, for the tool rows
 * fixture (`?rows=answers`): the answer before housekeeping and a sign-off, the reply before an answered question,
 * the reply a steer answered, an empty last reply, a progress note and its final answer, and a call run after the answer.
 */
export function answerTurns(requestId: (index: number) => string, first: number) {
  const requests: LiveRequest[] = []
  const blocks: LiveSnapshot["blocks"] = []
  let call = 0
  const tool = (name: string, input: Record<string, JsonValue>, output = "ok") =>
    blocks.push({ type: "tool", id: `answer-call-${call++}`, name, title: name, input: JSON.stringify(input, null, 2), output, status: "completed" })
  const text = (words: string, phase?: "commentary" | "final_answer") => blocks.push({ type: "text", text: words, ...(phase && { phase }) })
  let turn = first
  const ask = (words: string) => {
    const id = requestId(turn++)
    requests.push({ id, text: words, attachments: [], status: "completed" })
    blocks.push({ type: "user", text: words, requestId: id })
    return id
  }

  ask("Why does sign-in loop back to the start?")
  tool("Read", { path: "/fixture/mako/src/auth/session.ts" })
  tool("StrReplace", { path: "/fixture/mako/src/auth/session.ts", old_string: "domain: callbackHost", new_string: "domain: apexDomain" })
  text("The session cookie was set on the callback's host, but the app reads it on the apex domain, so every request after sign-in looked signed out and went back to the start. I scoped the cookie to the apex domain in `session.ts`; the sign-in check passes and the pull request is up as #38.")
  tool("updateTodos", { todos: [{ content: "Scope the cookie", status: "completed" }] })
  tool("mcp__mako__pull_request_status", { number: 38 })
  text("Watching #38.")

  ask("Fix the cookie scope")
  tool("Read", { path: "/fixture/mako/src/auth/callback.ts" })
  text("There are two ways to fix it: scope the cookie to the apex domain, which every app shares, or move the callback onto the apex so the cookie lands where it's read. Which do you want?")
  tool("AskUserQuestion", { questions: [{ question: "Which fix?", options: [{ label: "Scope the cookie" }, { label: "Move the callback" }] }] }, "Scope the cookie")
  tool("StrReplace", { path: "/fixture/mako/src/auth/session.ts", old_string: "a", new_string: "b" })
  text("Scoped the cookie to the apex domain; sign-in passes.")

  const steered = ask("Clean up the session helpers")
  tool("Read", { path: "/fixture/mako/src/auth/helpers.ts" })
  text("The helpers repeat the cookie options in four places, and `session.ts` builds them a fifth way. I'm folding them into one `cookieOptions()` and calling it from each, `session.ts` included, so the scope can't drift again.")
  for (const file of ["helpers.ts", "session.ts", "callback.ts"]) tool("StrReplace", { path: `/fixture/mako/src/auth/${file}`, old_string: "a", new_string: "b" })
  blocks.push({ type: "user", text: "Leave session.ts alone; only touch the helpers.", steeringFor: steered })
  tool("StrReplace", { path: "/fixture/mako/src/auth/session.ts", old_string: "b", new_string: "a" })
  text("Put `session.ts` back; only the helpers changed.")

  ask("Is the sign-in check green now?")
  tool("Shell", { command: "npm run e2e -- sign-in" })
  text("Yes: all 42 sign-in checks pass.")
  tool("updateTodos", { todos: [{ content: "Rerun sign-in", status: "completed" }] })
  text(" \n")

  ask("Rerun the flaky check")
  text("I'm rerunning the sign-in check twice.", "commentary")
  tool("Shell", { command: "npm run e2e -- sign-in --repeat 2" })
  text("It passed twice in a row. The flake was a cookie left over from the run before; the check now clears it first.", "final_answer")
  tool("AwaitShell", { shell: "e2e" })
  text("Waiting on the second run's report.", "commentary")

  ask("Push the fix")
  tool("Shell", { command: "git status --short" })
  text("Everything is committed: the cookie scope, the helper cleanup and the check's cleanup step, as three commits on `fix/sign-in-loop`. Pushing it now so #38 picks them up.\n\n- `session.ts`: cookie on the apex domain\n- `helpers.ts`: one `cookieOptions()`\n- the sign-in check clears its cookie first")
  tool("Shell", { command: "git push" })
  return { requests, blocks }
}
