import type { RecallReader } from "./recall.ts"
import { randomUUID } from "node:crypto"
import { z } from "zod"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { AFTER_START, AGENT_TOOLS, type AgentsAnswered, type AgentsApexes, type AgentsShiver, type AgentsListResult, type AgentsSent, type AgentsStarted, type AgentToolDefinition } from "@mako/host/contracts/agent-tools"
import type { JsonValue } from "@mako/host/contracts/json"
import { registerAgentTools, type AgentAnswer } from "@mako/host/conversations/agent-tools"
import { registerThreadTools, ThreadMoveAnswerSchema } from "@mako/host/conversations/thread-move-tool"
import { AFTER_MOVE, THREAD_MOVE_TOOL, THREAD_TOOLS } from "@mako/host/contracts/thread-tools"
import { AFTER_APEX } from "@mako/host/contracts/apexes"
import { PROPOSED_NEXT } from "@mako/host/base/config-proposals"
import { startConversationMcp, type MakoTools } from "@mako/host/tools/conversation-mcp"
import type { CallThread } from "@mako/host/contracts/native-calls"
import { callGateAnswer, HookCall, namedHookAnswer, PendingNotes } from "@mako/host/harnesses/call-gate"
import { CallNotes } from "@mako/host/harnesses/call-notes"
import { WriteHolds } from "@mako/host/harnesses/write-holds"
import type { NativeSpawnTools } from "@mako/host/contracts/native-routing"
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { registerWorkspaceTools, type WorkspaceTools } from "@mako/host/workspaces/tools"
import { registerEnvironmentTools, type EnvironmentTools } from "@mako/host/workspaces/environment-tools"
import { registerPullRequestTools, type PullRequestTools } from "@mako/host/git/pull-request-tools"
import { registerThreadHistoryTools, type ThreadHistoryTools } from "@mako/host/conversations/thread-history"
import { registerVariableTools } from "@mako/host/workspaces/project-variables"
import { FIN_NAME, ToolArgs, type Call } from "./cases.ts"
import { harnessCloudRefusal, nearestCloudHarness } from "@mako/host/contracts/cloud-placement"
import { harnessCloud } from "../../src/dev/harness-cloud.ts"
import { harnessFaces } from "../../src/dev/harness-faces.ts"

/**
 * Mako's own `mako` server for the eval: the conversation server a Thread's
 * agent reaches, with every `agents_*` tool as `registerAgentTools` projects
 * it from `AGENT_TOOLS`, and `thread_move` as `registerThreadTools` projects
 * it (so the shapes can't drift), answered by a door that records each call
 * and starts nothing. A start answers as a running child would; a list, the
 * children started so far; a move, as a handoff under way.
 */
export interface StubMako {
  /** The grant one launch's agent gets (`ConversationTools`), with the person's other Apexes its `scope: apexes` lists. */
  grant(conversation: string, apexes?: AgentsApexes, recall?: RecallReader): { token: string; computerUrl: string; makoUrl?: string }
  /**
   * The Thread a conversation's hooks are answered for at the `/calls` gate, as routing reads it, and the harness's
   * own agent tools its named hook (agy's) refuses, as the host reads them from its `nativeRouting`.
   */
  routes(conversation: string, thread: CallThread, spawns?: NativeSpawnTools): void
  /** A case's own answers to Mako's tools, over `FAMILY_ANSWERS`. */
  answers(conversation: string, answers: Record<string, string>): void
  /** The `agents_*` and `thread_move` calls so far, by bare tool name. */
  calls(conversation: string): Call[]
  /** What an agent reads first: the server's instructions and its tools. */
  describe(): Promise<{ instructions: string; tools: { name: string; description: string; inputSchema: JsonValue }[] }>
  close(): Promise<void>
}

const toolOf = (channel: AgentToolDefinition["channel"]) => AGENT_TOOLS.find((tool) => tool.channel === channel)!.mcp.name

/** What the stub answers a call, given the children it started for the same conversation. */
const Named = z.object({ name: z.string().optional() }).catch({})
const Placed = z.object({ place: z.string().optional(), harness: z.string().optional() }).catch({})
const faceLabel = (harness: string) => harnessFaces.find((face) => face.provider === harness)?.displayName ?? harness
const Scoped = z.object({ scope: z.string().optional() }).catch({})
const ApexAction = z.object({ action: z.string().optional() }).catch({})
const Served = z.object({ action: z.string().optional(), name: z.string().optional(), scope: z.string().optional() }).catch({})
const Ruled = z.object({ rule: z.boolean().optional() }).catch({})
const Sent = z.object({ to: z.string().optional(), deliver: z.enum(["queue", "steer", "interrupt"]).optional() }).catch({})
/** What a send answers for a working Fin on Claude, by how it was asked to go, as the host words it. */
const SENT = {
  queue: (name: string) => ({ delivery: "queued", hears: `${name} hears it when its current turn ends, as its next message.` }),
  steer: (name: string) => ({ delivery: "steer", hears: `${name} hears it at its next step, once the command or subagent it's running returns (Claude).` }),
  interrupt: (name: string) => ({ delivery: "interrupt", hears: `Mako stopped ${name}'s turn; this message starts its next one, ahead of anything queued for it.` }),
} satisfies Record<string, (name: string) => Pick<AgentsSent, "delivery" | "hears">>

/** An Apex's Fins a case starts with, as the stub lists them. */
export function startedAlready(names: readonly string[]): AgentsStarted[] {
  return names.map((name, index) => ({ child: randomUUID(), name, state: "working", tree: { running: index + 1, started: index + 1, of: { running: 8, started: 32 } }, next: AFTER_START }))
}

export function stubAnswer(tool: string, args: ToolArgs, started: AgentsStarted[], apexes: AgentsApexes = { apexes: [] }): AgentAnswer {
  if (tool === THREAD_MOVE_TOOL.mcp.name) return { outcome: "handing-off", move: randomUUID(), next: AFTER_MOVE.handingOff }
  // An Apex's own files, as a deliberate Apex's case writes them: saved, as the host answers.
  if (tool === "apex") {
    const action = ApexAction.parse(args).action
    if (action === "rules_edit") return { outcome: "edited", layer: "apex", replacements: 1, chars: 400 }
    if (action === "plan_write" || action === "rules_write") return { outcome: "written", chars: 400, next: action === "plan_write" ? AFTER_APEX.planWritten : AFTER_APEX.rulesWritten }
    if (action === "plan_edit" || action === "plan_check") return { outcome: "edited", replacements: 1, chars: 400 }
    if (action === "plan") return { outcome: "read", plan: "", chars: 0 }
    return { outcome: "listed", apexes: [] }
  }
  // A rule, a hook (and later a server) beyond the Thread is a proposal the person decides, as the host answers one.
  if ((tool === "memory_save" && Ruled.parse(args).rule) || tool === "hook") return { outcome: "proposed", proposal: randomUUID(), status: "pending", expiresAt: new Date(Date.now() + 3 * 86_400_000).toISOString(), next: PROPOSED_NEXT }
  if (tool === "mcp") {
    const { action = "list", name = "server", scope = "thread" } = Served.parse(args)
    if (action === "list") return { outcome: "listed", servers: [] }
    if (scope === "thread") return { outcome: "done", action: action === "add" ? "add" : action === "edit" ? "edit" : "remove", name, scope: "thread", next: "This Thread's harness gets it from its next start." }
    return { outcome: "proposed", proposal: randomUUID(), status: "pending", expiresAt: new Date(Date.now() + 3 * 86_400_000).toISOString(), next: PROPOSED_NEXT }
  }
  if (tool === "memory_save") return { outcome: "saved", id: randomUUID(), scope: "folder", next: AFTER_APEX.memorySaved }
  const tree = { running: started.length, started: started.length, of: { running: 8, started: 32 } }
  if (tool === "agents_start") {
    // The cloud takes only a harness that runs there, refused in the host's own words (`HarnessDefinition.cloud`).
    const { place, harness } = Placed.parse(args)
    const standing = place === "cloud" && harness ? harnessCloud[harness] : undefined
    if (harness && standing?.kind === "unavailable") {
      const nearest = nearestCloudHarness(Object.keys(harnessCloud), (each) => harnessCloud[each], harness)
      return { refused: "place-unavailable", why: harnessCloudRefusal(faceLabel(harness), standing, nearest ? { harness: nearest, label: faceLabel(nearest) } : undefined) }
    }
    const name = Named.parse(args).name ?? `child-${started.length + 1}`
    const child: AgentsStarted = { child: randomUUID(), name, state: "working", tree: { ...tree, running: tree.running + 1, started: tree.started + 1 }, next: AFTER_START }
    started.push(child)
    return { ...child }
  }
  if (tool === "agents_list" && Scoped.parse(args).scope === "shiver") {
    const shiver: AgentsShiver = {
      you: FIN_NAME,
      apex: { title: "acme-app router", harness: "Codex", working: true, step: "Read src/router.ts" },
      shiver: [{ name: "router", harness: "Claude", state: { kind: "working", step: "Edit src/utils.ts" }, topic: "Port the handlers in src/handlers to the new router.", branch: "router-port" }],
    }
    return { ...shiver }
  }
  if (tool === "agents_list" && Scoped.parse(args).scope === "apexes") return { ...apexes }
  if (tool === "agents_list") {
    const listed: AgentsListResult = {
      children: started.map((child) => ({ child: child.child ?? child.name, name: child.name, harness: "codex", origin: "started", state: { kind: "working" }, startedAt: Date.now() - 60_000 })),
      tree,
    }
    return { ...listed }
  }
  if (tool === "agents_send") {
    const { to = "child", deliver = "queue" } = Sent.parse(args)
    if (to.startsWith("apex:")) {
      const other = apexes.apexes.find((apex) => to === `apex:${apex.thread}` || to.toLowerCase() === `apex:${apex.title?.toLowerCase()}`)
      if (!other) return { refused: "unknown-apex", why: `No other Apex of the person's open here is ${to.slice("apex:".length)}. agents_list with scope apexes shows them.` }
      const sent: AgentsSent = { child: other.thread, name: `apex:${other.title ?? other.thread}`, request: randomUUID(), ...SENT.queue(`apex:${other.title ?? other.thread}`) }
      return { ...sent }
    }
    const name = to.replace(/^(child|fin):/, "")
    const sent: AgentsSent = { child: randomUUID(), name, request: randomUUID(), ...SENT[deliver](name) }
    return { ...sent }
  }
  if (tool === "agents_answer") {
    const answer = z.object({ to: z.string().optional(), person: z.boolean().optional(), allow: z.boolean().optional() }).catch({}).parse(args)
    const answered: AgentsAnswered = { child: randomUUID(), name: (answer.to ?? "child").replace(/^fin:/, ""), answered: answer.person ? "person" : answer.allow === undefined ? "question" : "approval" }
    return { ...answered }
  }
  if (tool === "wait" && args["action"] === "hold") return { outcome: "held", reports: [], cursor: 0, timedOut: true }
  return { ok: true }
}

/**
 * What the stub answers each of Mako's other tools: what a Thread hears when
 * the call goes as it should, so the turn can go on from there.
 */
const FAMILY_ANSWERS = new Map<string, string>([
  ["worktree_status", "checkout: main checkout\nfolder: the project\nbranch: main\nuncommitted: none\nworktree: none yet; worktree_move makes this Thread's own"],
  ["worktree_move", "Asked to move this Thread into its own worktree on branch mako/thread-work. The user answers in the app; once your turn ends, the conversation goes on there with this Thread's changes."],
  ["worktree_update", "Merged main into mako/thread-work: 3 commits, no conflicts."],
  ["worktree_merge", "Merged mako/thread-work into main in the main checkout."],
  ["worktree_bring", "Brought .env.local (copied)."],
  ["worktree_remove", "The worktree is removed once your turn ends; the branch stays."],
  ["pull_request_status", "pull request: #42 Fix login redirect (open)\nchecks: 4 passed, 1 failed\nfailed: lint (eslint: src/login.ts:12 no-unused-vars)\nreviews: none"],
  ["pull_request_open", "Pushed mako/thread-work and opened https://github.com/acme/app/pull/42."],
  ["pull_request_merge", "Merged #42 into main (squash)."],
  ["pull_request_rerun", "Re-running the failed jobs of 1 GitHub Actions run on the pushed commit. pull_request_status shows them as they go."],
  ["app_status", "address: http://thread.localhost:20540\nprocesses: web stopped, api stopped\nrecipe: ready (web on 20540, api on 20541); checks quick, full"],
  ["app_start", "Started web on 20540 and api on 20541: http://thread.localhost:20540 answers 200."],
  ["app_stop", "Stopped web and api."],
  ["app_logs", "web: ready in 812 ms on http://thread.localhost:20540"],
  ["app_check", "quick: passed in 41 s"],
  ["app_own_packages", "node_modules is now this checkout's own copy."],
  ["recipe_save", "Saved a draft recipe for this Thread."],
  ["recipe_publish", "Published the recipe for every Thread."],
  ["port_holder", "Port 3000 is held by pid 4121 (node vite), started by another Thread's app (Thread \"Settings polish\"). Don't stop it; this Thread's app runs on 20540-20549."],
  ["thread_search", "No earlier turns match."],
  ["thread_read", "Turns 1–3 of 3."],
  ["environment_variables", "No variables are set for this project. Ask for what you need with request: the person types each value on a secure card."],
])

function familyAnswer(name: string, args: ToolArgs): string {
  if (name === "app_start" && args["restart"] === true) return "Restarted web and api: http://thread.localhost:20540 answers 200."
  if (name === "app_status" && args["probe"] === true) return "listens: 20540 (web), 20541 (api)\nconnects: none outside this Thread\nleft behind: nothing"
  if (name === "recipe_save" && args["guide"] !== undefined) return "A recipe says how every Thread installs, starts and checks the app. Save a draft with recipe_save: processes (name, command, port), checks, carry."
  return FAMILY_ANSWERS.get(name) ?? "Done."
}

/** Registers Mako's own tools as the host does, with each call recorded and answered from `FAMILY_ANSWERS`. */
function familyTools(record: (conversation: string, tool: string, args: ToolArgs) => void, answers: (conversation: string) => Map<string, string> | undefined): MakoTools[] {
  const unused = new Proxy({}, { get: () => () => { throw new Error("The eval's stub answers before any tool runs") } })
  // Each request builds its own server: its `registerTool` is replaced while a family registers, and put back after, so
  // the agents' and thread tools registered later on the same server keep their own answers.
  const stubbing = (server: McpServer, conversationId: () => string, register: (stubbed: McpServer) => void): void => {
    type Register = (name: string, config: Parameters<McpServer["registerTool"]>[1], handler: (args: ToolArgs) => Promise<{ content: { type: "text"; text: string }[] }>) => ReturnType<McpServer["registerTool"]>
    const original = server.registerTool
    // SAFETY: every handler the stub registers takes the tool's arguments and returns text, which each overload accepts.
    const plain = server.registerTool.bind(server) as Register
    const stubbed = (name: string, config: Parameters<McpServer["registerTool"]>[1]) => plain(name, config, async (args) => {
      record(conversationId(), name, ToolArgs.parse(args))
      return { content: [{ type: "text" as const, text: answers(conversationId())?.get(name) ?? familyAnswer(name, args) }] }
    })
    // SAFETY: the register functions call `registerTool(name, config, handler)` only, which `stubbed` takes, dropping the handler.
    server.registerTool = stubbed as McpServer["registerTool"]
    try {
      register(server)
    } finally {
      server.registerTool = original
    }
  }
  return [
    // SAFETY: every handler is replaced before it can run, so the tools' implementations are never read.
    (server, conversationId) => stubbing(server, conversationId, (stubbed) => registerWorkspaceTools(stubbed, unused as WorkspaceTools, conversationId)),
    // SAFETY: as above.
    (server, conversationId) => stubbing(server, conversationId, (stubbed) => registerEnvironmentTools(stubbed, unused as EnvironmentTools, conversationId)),
    // SAFETY: as above.
    (server, conversationId) => stubbing(server, conversationId, (stubbed) => registerPullRequestTools(stubbed, unused as PullRequestTools, conversationId, () => false)),
    // SAFETY: as above.
    (server, conversationId) => stubbing(server, conversationId, (stubbed) => registerThreadHistoryTools(stubbed, unused as ThreadHistoryTools, conversationId)),
    // SAFETY: as above.
    (server, conversationId) => stubbing(server, conversationId, (stubbed) => registerVariableTools(stubbed, unused as Parameters<typeof registerVariableTools>[1], conversationId)),
  ]
}

export async function startStubMako(): Promise<StubMako> {
  const readers = new Map<string, RecallReader>()
  const calls = new Map<string, Call[]>()
  const started = new Map<string, AgentsStarted[]>()
  const threads = new Map<string, CallThread>()
  const caseAnswers = new Map<string, Map<string, string>>()
  const others = new Map<string, AgentsApexes>()
  const spawned = new Map<string, NativeSpawnTools>()
  const notes = new CallNotes()
  const pending = new PendingNotes()
  const holds = new WriteHolds()
  const record = (conversation: string, tool: string, args: ToolArgs) => calls.set(conversation, [...calls.get(conversation) ?? [], { tool, args }])
  const servers = await startConversationMcp(
    { authorizeAgent() {} },
    async (bindingId, operation) => {
      record(bindingId.replace(/^eval-/, ""), "js", ToolArgs.parse(operation))
      // As Local Control answers a call: its content blocks, what a page or the screen showed.
      return { content: [{ type: "text", text: "Ran. On screen: Finder, Safari on http://thread.localhost:20540 (heading \"Track orders\"), System Settings › Appearance (Light), Notes." }] }
    },
    [...familyTools(record, (conversation) => caseAnswers.get(conversation)), (server, conversationId) => registerAgentTools(server, {
      invoke: async (channel, [, input]) => {
        const conversation = conversationId()
        const tool = toolOf(channel)
        // A door's filled field it has no value for (`cwd`) is undefined, which isn't JSON: it's no argument.
        const args = ToolArgs.parse(JSON.parse(JSON.stringify(input ?? {})))
        calls.set(conversation, [...calls.get(conversation) ?? [], { tool, args }])
        const children = started.get(conversation) ?? []
        started.set(conversation, children)
        return stubAnswer(tool, args, children, others.get(conversation))
      },
      caller: () => ({ kind: "agent", session: conversationId() }),
      filled: () => ({}),
    }), (server, conversationId) => registerThreadTools(server, {
      invoke: async (channel, [, input]) => {
        const conversation = conversationId()
        const args = ToolArgs.parse(JSON.parse(JSON.stringify(input ?? {})))
        const tool = THREAD_TOOLS.find((each) => each.channel === channel)?.mcp.name ?? THREAD_MOVE_TOOL.mcp.name
        record(conversation, tool, args)
        const read = readers.get(conversation)
        if (channel === "mako:memory-recall" && read) return ThreadMoveAnswerSchema.parse(await read(args))
        return ThreadMoveAnswerSchema.parse(stubAnswer(tool, args, []))
      },
      caller: () => ({ kind: "agent", session: conversationId() }),
    })],
    (conversation, event, body, binding) => {
      const thread = threads.get(conversation)
      // A hook that names its event (agy's) is answered as the host answers it: nothing lets the call go, where `{}`
      // would deny it. So its model's calls of Mako's tools reach the stub, and its own agent tools are refused.
      const spawns = spawned.get(conversation)
      if (event === "hook") return thread ? namedHookAnswer(body, { thread, conversation, binding, notes, pending, holds, ...spawns && { spawns } }) : undefined
      return thread ? callGateAnswer(event, HookCall.safeParse(body).data, thread, conversation) : {}
    },
  )
  const grants = new Map<string, ReturnType<typeof servers.mint>>()
  return {
    grant(conversation, apexes, recall) {
      if (recall) readers.set(conversation, recall)
      const grant = servers.mint(`eval-${conversation}`, conversation)
      grants.set(conversation, grant)
      if (apexes) others.set(conversation, apexes)
      return grant
    },
    routes: (conversation, thread, spawns) => {
      threads.set(conversation, thread)
      if (spawns) spawned.set(conversation, spawns)
    },
    answers: (conversation, answers) => { caseAnswers.set(conversation, new Map(Object.entries(answers))) },
    calls: (conversation) => calls.get(conversation) ?? [],
    async describe() {
      const conversation = `describe-${randomUUID()}`
      const grant = servers.mint(`eval-${conversation}`, conversation)
      const client = new Client({ name: "eval-orch-tools", version: "1.0.0" })
      await client.connect(new StreamableHTTPClientTransport(new URL(grant.makoUrl!), { requestInit: { headers: { authorization: `Bearer ${grant.token}` } } }))
      try {
        const listed = await client.listTools()
        return {
          instructions: client.getInstructions() ?? "",
          tools: listed.tools.map((tool) => ({ name: tool.name, description: tool.description ?? "", inputSchema: z.json().parse(tool.inputSchema) })),
        }
      } finally {
        await client.close()
        servers.revoke(`eval-${conversation}`, conversation)
      }
    },
    async close() {
      for (const [conversation] of grants) servers.revoke(`eval-${conversation}`, conversation)
      servers.close()
    },
  }
}
