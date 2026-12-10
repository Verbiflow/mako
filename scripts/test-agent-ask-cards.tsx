/** @jsxRuntime automatic */
import assert from "node:assert/strict"
import { renderToStaticMarkup } from "react-dom/server"
import type { AgentAsk, AgentAskWant, VariablesProvide } from "@mako/host/contracts/agent-asks"
import type { FinAsk, NativeAgent } from "@mako/host/contracts/native-agents"
import { approvalWords } from "@mako/host/contracts/children"
import { serverSecretsDetail, serverSignInDetail, variablesDetail } from "@mako/host/contracts/variables-ask-words"
import type { FinInboxItem } from "../src/state/inbox"

/**
 * What an agent asks below full access through Mako's tools, and its answers, without a window (`agent-ask-cards.ts`,
 * `ask-card.ts`, `project-variables.ts`, the Inbox's rows and causes):
 * - a move to the cloud or to another device, and a return from a cloud Thread, in the card's words, each answer
 *   reaching the conversation's host; a refused answer leaves the ask answerable; the Inbox, which can't bring a Thread
 *   back, says where to;
 * - a Fin's ask through its Apex reads in its own words ("Move to the cloud", "Keep here"), never as a command's approval;
 * - values asked for: a secure field each, Provide waiting for every value, each written as Settings writes it (by the
 *   repository on the account, a server's to that server alone) before the allow; Not now writes nothing; a server that
 *   signs in has one button and no field; two Threads waiting on one value are one Inbox row, answered once.
 */

const log: string[] = []
const answers: Array<{ conversation: string; ask: string; allow: boolean }> = []
const responds: Array<{ apex: string; fin: string; option?: number; allow?: boolean }> = []
let refuseNext = false
let here = false
const asks = new Map<string, AgentAsk>()
const bridge = {
  answerAgentAsk: async (conversation: string, ask: string, allow: boolean) => {
    if (refuseNext) {
      refuseNext = false
      return { outcome: "unavailable", ask }
    }
    answers.push({ conversation, ask, allow })
    return { outcome: "answered", ask, allow, want: asks.get(ask)!.want }
  },
  liveSnapshot: async () => null,
  agentsRespond: async (apex: string, input: { fin: string; option?: number; allow?: boolean }) => {
    log.push(`respond ${input.fin}`)
    responds.push({ apex, fin: input.fin, ...(input.option !== undefined && { option: input.option }), ...(input.allow !== undefined && { allow: input.allow }) })
    return { ok: true }
  },
  projectVariables: async (folder: string) => ({ folder, variables: [], here }),
  projectVariablesWrite: async (folder: string, write: { name: string; scope: string }) => {
    log.push(`write ${write.scope}:${write.name}`)
    return { folder, variables: [], here }
  },
  projectVariablesHere: async (folder: string, on: boolean) => {
    log.push(`here ${on}`)
    here = on
    return { folder, variables: [], here }
  },
  variablesPut: async (put: { name: string; scope: string; repository?: string }) => {
    log.push(`put ${put.scope}:${put.repository}:${put.name}`)
  },
  provideMcpSecret: async (server: string, name: string) => {
    log.push(`secret ${server}/${name}`)
  },
  signInMcpServer: async (server: string) => {
    log.push(`sign-in ${server}`)
    return { signedIn: true }
  },
}
Object.defineProperty(globalThis, "window", { value: { mako: bridge }, configurable: true })
Object.assign(globalThis, { requestAnimationFrame: (run: () => void) => setTimeout(run, 16), cancelAnimationFrame: clearTimeout })
const { agentAskCard } = await import("../src/state/agent-ask-cards")
const { runChoice, wantLine } = await import("../src/lib/ask-card")
const { answerVariables, answerSignIn, projectVariablesStore, setVariablesWriter } = await import("../src/state/project-variables")
const { answerFin, personAsks } = await import("../src/state/fin-asks")
const { byCause, answerCause } = await import("../src/components/inbox/inbox-causes")
const { VariablesAsk } = await import("../src/components/composer/variables-ask")
const { AskRow } = await import("../src/components/inbox/inbox-rows")

const CONVERSATION = "c-apex"
let count = 0
const ask = (want: AgentAskWant): AgentAsk => {
  // SAFETY: an ask as the host lists it: its id, when it came and what it wants; the cards read nothing else of it.
  const made = { id: `ask-${++count}`, at: count, want } as AgentAsk
  asks.set(made.id, made)
  return made
}
const choice = (card: ReturnType<typeof agentAskCard>, answer: string) => card.choices.find((each) => each.answer === answer)!
const html = (node: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(node)
/** Each answer button's value and words, its number key's cap left out. */
const answersOf = (markup: string, attr: string) => [...markup.matchAll(new RegExp(`<button[^>]*${attr}="([^"]+)"[^>]*>(.*?)</button>`, "g"))].map((match) => [match[1]!, match[2]!.replace(/<kbd[^>]*>.*?<\/kbd>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()])
const text = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()

// 1. A move to the cloud: its words, Keep here and Move to the cloud reaching the host.
{
  const move = ask({ kind: "move", move: "m-1", handsOff: false })
  const card = agentAskCard(CONVERSATION, move, "Codex")
  assert.equal(wantLine(card), "Wants to move this Thread to the cloud")
  assert.deepEqual(card.choices.map((each) => [each.answer, each.label, Boolean(each.primary)]), [["allow", "Move to the cloud", true], ["keep", "Keep here", false]], "the safe answer doesn't read as the one to take")
  assert.equal(await choice(card, "keep").choose(), true)
  assert.deepEqual(answers.at(-1), { conversation: CONVERSATION, ask: move.id, allow: false }, "Keep here reaches the host")
  assert.equal(await choice(card, "allow").choose(), true)
  assert.equal(answers.at(-1)?.allow, true, "Move to the cloud allows it")
  // To another of the person's devices: named, and allowed by its name.
  const device = agentAskCard(CONVERSATION, ask({ kind: "move", move: "m-2", handsOff: false, to: { device: "d-1", name: "build-box" } }), "Codex")
  assert.equal(wantLine(device), "Wants to move this Thread to build-box")
  assert.equal(choice(device, "allow").label, "Move to build-box")
}

// 2. An answer the host refuses frees the card, so the ask can be answered again; one that lands keeps it held.
{
  const move = ask({ kind: "move", move: "m-3", handsOff: false })
  const card = agentAskCard(CONVERSATION, move, "Codex")
  const held: boolean[] = []
  refuseNext = true
  assert.equal(await runChoice(choice(card, "allow"), (busy) => held.push(busy)), false)
  assert.deepEqual(held, [true, false], "a refused answer leaves the ask answerable")
  held.length = 0
  assert.equal(await runChoice(choice(card, "allow"), (busy) => held.push(busy)), true)
  assert.deepEqual(held, [true], "an answer that landed holds the card until the ask goes")
  assert.equal(answers.at(-1)?.allow, true)
}

// 3. From inside a cloud Thread: allowed, the surface brings it back; the Inbox can't, so it says where to.
{
  const back = ask({ kind: "back" })
  assert.equal(wantLine(agentAskCard(CONVERSATION, back, "Codex")), "Wants to bring this Thread back to your Mac")
  const inbox = agentAskCard(CONVERSATION, back, "Codex")
  assert.deepEqual(inbox.choices, [], "only the card can press Bring it back")
  assert.equal(inbox.note, "Bring it back from its Thread", "the Inbox says where to answer it")
  const pressed: string[] = []
  const card = agentAskCard(CONVERSATION, back, "Codex", (id) => pressed.push(id))
  assert.equal(choice(card, "allow").label, "Bring it back")
  assert.equal(await choice(card, "allow").choose(), true)
  assert.deepEqual(pressed, [CONVERSATION], "allowed, it's the surface's Bring it back")
}

// 4. Values for the project: the card's words, a secure field each, Provide waiting for every value.
const STRIPE: VariablesProvide & { kind: "variables"; why: string } = { kind: "variables", names: ["STRIPE_KEY", "STRIPE_WEBHOOK_SECRET"], why: "Charges in the checkout tests", scope: "project", cwd: "/Users/you/mako" }
{
  const variables = ask(STRIPE)
  const card = agentAskCard(CONVERSATION, variables, "Codex")
  assert.equal(wantLine(card), "Wants STRIPE_KEY and STRIPE_WEBHOOK_SECRET for this project")
  assert.equal(card.description, "Charges in the checkout tests")
  assert.deepEqual(card.choices.map((each) => each.label), ["Provide", "Not now"])
  assert.match(variablesDetail(STRIPE.names), /The agent hears only that they were provided\.$/)
  // SAFETY: the card reads only whether the project is on here and its values' names of the folder's reading.
  projectVariablesStore.set({ byFolder: { [STRIPE.cwd]: { folder: STRIPE.cwd, variables: [], here: false } as never } })
  const markup = html(<VariablesAsk said={[card.description]} provide={STRIPE} allow="Provide" keep="Not now" onAnswer={async () => true} />)
  assert.equal([...markup.matchAll(/<input[^>]*type="password"/g)].length, 2, "a secure field each")
  assert.deepEqual([...markup.matchAll(/data-variable="(\w+)"/g)].map((match) => match[1]), ["STRIPE_KEY", "STRIPE_WEBHOOK_SECRET"])
  assert.match(text(markup), /Charges in the checkout tests .*hears only/)
  assert.match(markup, /from then on/, "a project not on here says its Threads here get its variables once provided")
  assert.match(markup, /<button[^>]*data-ask-send="true"[^>]*disabled=""[^>]*>Provide<\/button>/, "Provide waits for every value")
  const { variablesReady } = await import("../src/state/project-variables")
  assert.equal(variablesReady(STRIPE.names, {}), false)
  assert.equal(variablesReady(STRIPE.names, { STRIPE_KEY: "sk_test_mock_value_1" }), false, "and for the second")
  assert.equal(variablesReady(STRIPE.names, { STRIPE_KEY: "sk_test_mock_value_1", STRIPE_WEBHOOK_SECRET: "whsec_mock_value_2" }), true)
  assert.equal(variablesReady(["A"], { A: "two\nlines" }), false, "a value Settings would refuse isn't ready")

  // Provide writes each value as Settings does, turns the project on here, and only then allows.
  log.length = 0
  const landed = await answerVariables(STRIPE, { STRIPE_KEY: "sk_test_mock_value_1", STRIPE_WEBHOOK_SECRET: "whsec_mock_value_2" }, true, async (allow) => {
    log.push(`allow ${allow}`)
    // SAFETY: an agent ask's choice resolves to whether the host took the answer, as `runChoice` reads it.
    return choice(card, allow ? "allow" : "keep").choose() as Promise<boolean>
  })
  assert.equal(landed, true)
  assert.deepEqual(log, ["write project:STRIPE_KEY", "write project:STRIPE_WEBHOOK_SECRET", "here true", "allow true"], "each value written, the project on here, then the allow")
  assert.deepEqual(answers.at(-1), { conversation: CONVERSATION, ask: variables.id, allow: true })
  // Not now declines and writes nothing.
  log.length = 0
  assert.equal(await answerVariables(STRIPE, { STRIPE_KEY: "typed" }, false, async (allow) => (log.push(`allow ${allow}`), true)), true)
  assert.deepEqual(log, ["allow false"], "Not now writes nothing")
  // A value missing writes nothing and allows nothing.
  log.length = 0
  assert.equal(await answerVariables(STRIPE, { STRIPE_KEY: "only one" }, true, async (allow) => (log.push(`allow ${allow}`), true)), false)
  assert.ok(!log.includes("allow true"), "no allow without every value")

  // An ask that names its repository goes to the account by it; the phone writes through its own sign-in.
  log.length = 0
  here = true
  const repository = { ...STRIPE, repository: "https://github.com/acme/mako" }
  assert.equal(await answerVariables(repository, { STRIPE_KEY: "a", STRIPE_WEBHOOK_SECRET: "b" }, true, async () => true), true)
  assert.deepEqual(log, ["put project:https://github.com/acme/mako:STRIPE_KEY", "put project:https://github.com/acme/mako:STRIPE_WEBHOOK_SECRET"], "each value goes to the account by the ask's repository")
  const phone: string[] = []
  setVariablesWriter(async (put) => void phone.push(`${put.scope}:${put.repository}:${put.name}`))
  assert.equal(await answerVariables(repository, { STRIPE_KEY: "sk_test_mock_value_6", STRIPE_WEBHOOK_SECRET: "whsec_mock_value_7" }, true, async () => true), true)
  assert.deepEqual(phone, ["project:https://github.com/acme/mako:STRIPE_KEY", "project:https://github.com/acme/mako:STRIPE_WEBHOOK_SECRET"], "the phone writes each value to the account by the ask's repository")
  setVariablesWriter(undefined)
}

// 5. An MCP server's values: the same card, kept for that server alone; one that signs in has one button and no field.
{
  const server: VariablesProvide = { names: ["Authorization"], scope: "project", cwd: "/Users/you/mako", server: "linear" }
  const card = agentAskCard(CONVERSATION, ask({ kind: "variables", why: "Read the team's issues", ...server }), "Codex")
  assert.equal(wantLine(card), "Wants Authorization for the MCP server linear")
  assert.match(serverSecretsDetail("linear", ["Authorization"]), /for the MCP server linear alone/)
  assert.doesNotMatch(serverSecretsDetail("linear", ["Authorization"]), /account's variables/)
  const markup = html(<VariablesAsk provide={server} allow="Provide" keep="Not now" onAnswer={async () => true} />)
  assert.equal([...markup.matchAll(/type="password"/g)].length, 1)
  assert.doesNotMatch(markup, /from then on/, "a server's values aren't the project's")
  log.length = 0
  assert.equal(await answerVariables(server, { Authorization: "Bearer lin_mock_value_5" }, true, async (allow) => (log.push(`allow ${allow}`), true)), true)
  assert.deepEqual(log, ["secret linear/Authorization", "allow true"], "the value went to the server, by its name, and not to the project's variables")

  const signIn: VariablesProvide = { ...server, signIn: true }
  assert.equal(wantLine(agentAskCard(CONVERSATION, ask({ kind: "variables", why: "", ...signIn }), "Codex")), "Wants you to sign in to the MCP server linear")
  const button = html(<VariablesAsk provide={signIn} allow="Provide" keep="Not now" onAnswer={async () => true} />)
  assert.doesNotMatch(button, /<input/, "no field: the person signs in on the server's own page")
  assert.match(button, /data-ask-send="true"[^>]*>Sign in to linear<\/button>/)
  assert.match(serverSignInDetail("linear"), /opens linear's page in your browser/)
  log.length = 0
  assert.equal(await answerSignIn(signIn, true, async (allow) => (log.push(`allow ${allow}`), true)), true)
  assert.deepEqual(log, ["sign-in linear", "allow true"], "the person's button started the sign-in, then the allow")
}

// 6. A Fin's ask goes through its Apex, and reads in its own words wherever the person answers it.
// SAFETY: a Fin as its Apex's roster lists it, its ask in the shape `FinAsk` holds; the rows read nothing else.
const fin = (thread: string, title: string, finAsk: Pick<FinAsk, "kind" | "id" | "options"> & Partial<FinAsk>, question: string): NativeAgent =>
  ({ nativeId: `n-${thread}`, bindingId: "b", provider: "codex", title, observedAt: 0, child: { thread, state: { kind: "blocked", on: "person", question, ask: finAsk } } }) as never
const inboxItem = (agent: NativeAgent): FinInboxItem => {
  const [asked] = personAsks([agent])
  assert.ok(asked, `${agent.title} asks the person`)
  return { kind: "fin", key: `fin:${asked.fin}:${asked.ask.id}`, title: asked.title, harness: asked.harness, question: asked.question, since: 0, apex: { thread: "apex", title: "Mobile polish", conversation: CONVERSATION }, ask: asked, agent }
}
{
  const named = { kind: "approval", id: "a-fin", named: true, options: [{ label: "Move to the cloud" }, { label: "Keep here" }] } satisfies Partial<FinAsk>
  assert.deepEqual(approvalWords(named), { allow: "Move to the cloud", refuse: "Keep here" }, "a Fin's ask through Mako's tools answers in its own words")
  assert.deepEqual(approvalWords({ options: [{ label: "Yes" }, { label: "No" }] }), { allow: "Allow once", refuse: "Refuse" }, "a command's approval says Allow once")
  const item = inboxItem(fin("f-dictation", "Dictation fallback", named, "Wants to move this Thread to the cloud"))
  const row = html(<AskRow item={item} selected onSelect={() => {}} />)
  assert.deepEqual(answersOf(row, "data-inbox-answer"), [["allow", "Move to the cloud"], ["refuse", "Keep here"]], "the Inbox answers in the ask's words")
  assert.doesNotMatch(row, /Allow once|waits on this command/, "and not as a command's approval")
  assert.equal(await answerFin(CONVERSATION, item.ask, { allow: true }), true)
  assert.deepEqual(responds.at(-1), { apex: CONVERSATION, fin: "f-dictation", allow: true }, "its answer reaches the Apex's host as an allow")
}

// 7. Two Fins waiting on one value are one Inbox row: typed once, written once, then each Fin's ask allowed.
{
  const speech: VariablesProvide = { names: ["SPEECH_API_KEY"], scope: "project", cwd: "/Users/you/mako" }
  const first = inboxItem(fin("f-1", "Dictation fallback", { kind: "approval", id: "v-1", named: true, provide: speech, options: [{ label: "Provide" }, { label: "Not now" }] }, "Wants SPEECH_API_KEY for this project"))
  const second = inboxItem(fin("f-2", "Voice notes", { kind: "approval", id: "v-2", named: true, provide: speech, options: [{ label: "Provide" }, { label: "Not now" }] }, "Wants SPEECH_API_KEY for this project"))
  const rows = byCause([first, second])
  assert.equal(rows.length, 1, "one row for the two Fins' value")
  const cause = rows[0]!
  assert.ok(cause.kind === "cause")
  assert.equal(cause.title, "SPEECH_API_KEY")
  assert.equal(cause.question, "2 Threads wait on it: Dictation fallback and Voice notes")
  const markup = html(<AskRow item={cause} selected onSelect={() => {}} />)
  assert.match(markup, /data-variable="SPEECH_API_KEY"/, "the cause's field")
  assert.match(markup, />Provide to 2<\/button>/)
  log.length = 0
  here = true
  assert.equal(await answerVariables(speech, { SPEECH_API_KEY: "speech_mock_value_4" }, true, (allow) => answerCause(cause, allow)), true)
  assert.deepEqual(log, ["write project:SPEECH_API_KEY", "respond f-1", "respond f-2"], "the value written once, before each Fin's allow through its Apex")
  // One Fin's ask for values alone is its own row, answered the same way.
  assert.deepEqual(byCause([first]), [first])
  // A server's value two Fins wait on: "values for linear".
  const linear: VariablesProvide = { names: ["Authorization"], scope: "project", cwd: "/Users/you/mako", server: "linear" }
  const [serverRow] = byCause([
    inboxItem(fin("f-3", "Issue triage", { kind: "approval", id: "s-1", named: true, provide: linear }, "Wants Authorization for the MCP server linear")),
    inboxItem(fin("f-4", "Release notes", { kind: "approval", id: "s-2", named: true, provide: linear }, "Wants Authorization for the MCP server linear")),
  ])
  assert.ok(serverRow?.kind === "cause")
  assert.equal(serverRow.title, "values for linear")
  assert.match(serverRow.question, /^2 Threads wait on it/)
}

console.log("Agent ask cards: moves and returns in their words, refused answers free the card, values provided before the allow, a server's to it alone, a Fin's ask in its own words, one row per cause")
