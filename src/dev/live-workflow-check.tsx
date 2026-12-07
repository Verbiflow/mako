/* eslint-disable react-refresh/only-export-components -- This isolated acceptance entry exports controlled inputs; the application never imports it. */
import { fixtureHarnesses } from "./harness-fixtures"
import {
  preserveSendingDraft,
  interruptSendingDraft,
} from "@/state/send-recovery"
// Explicit isolated fixture; never imported by the application entry point.
import { Profiler, useState } from "react"
import { createRoot } from "react-dom/client"
import { Composer } from "@/components/composer/composer"
import { AppshotButton } from "@/components/composer/appshot-button"
import { registerSlot } from "@/extend/slots"
import { installComposerNotices } from "@/desk/notices"
import { HotIndicator } from "@/components/shell/hot-indicator"
import { AcpPanel } from "@/components/viewer/acp-panel"
import { Exchange } from "@/components/transcript/exchange"
import { ActivityMark } from "@/components/ui/activity-mark"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { MODE_DRAWS, resolvePreset } from "thinking-orbs"
import { AgentsPanel } from "@/components/inspector/agents-panel"
import { ThreadMark } from "@/components/rail/thread-status"
import type { ThreadStatus } from "@/state/thread-status"
import { WorkspaceFocusContext } from "@/components/stage/workspace-focus-context"
import { TooltipProvider } from "@/components/ui/tooltip"
import { Toaster } from "@/components/ui/sonner"
import { HostConnectionNotice } from "@/components/shell/host-connection-notice"
import { applyLiveBatch, applyLiveSnapshot } from "@/state/live-recovery"
import { updateLive } from "@/state/acp-live"
import { CHILDREN_BINDING, NativeAgentRosterSchema } from "@mako/host/contracts/native-agents"
import { acpStore } from "@/state/acp"
import { threadsStore } from "@/state/thread-store"
import { store } from "@/state/session"
import type { LiveSnapshot } from "@/lib/types"
import { TURN_CHANGES_VERSION, type TurnChanges } from "@mako/host/contracts/turn-changes"
import { installMockBridge } from "./mock-bridge"
import "../index.css"

const mock = installMockBridge()
// The answer's file link as the host resolves it: the guard, changed since, its line moved down by four.
const bridge = window.mako
if (bridge) window.mako = {
  ...bridge,
  resolveFileReferences: async (_source, spellings) => spellings.map((spelling) => spelling === "src/router/guard.ts:14"
    ? { kind: "file", file: { path: "/fixture/project/src/router/guard.ts", reason: "touched", place: { name: "project", folder: "src/router" }, touch: { kind: "wrote", at: Date.now() - 40_000 }, line: { was: 14, now: 18 } } }
    : spelling === "src/router/guard.test.ts"
      ? { kind: "file", file: { path: "/fixture/project/src/router/guard.test.ts", reason: "touched", place: { name: "project", folder: "src/router" }, touch: { kind: "wrote", at: Date.now() - 34_000 } } }
      : { kind: "none" }),
}
registerSlot("appshot", "composer.controls", AppshotButton, -10)
installComposerNotices()
const id = "11111111-1111-4111-8111-111111111111"
const requestId = "22222222-2222-4222-8222-222222222222"
const cwd = "/fixture/project"
const snapshot: LiveSnapshot = {
  session: {
    id,
    harness: "claude",
    nativeId: "fixture-parent",
    cwd,
    title: "Review the routing changes",
    connection: "connected",
    status: "ready",
    modes: [
      { id: "default", name: "Ask for approval" },
      { id: "plan", name: "Plan" },
    ],
    currentMode: "default",
    configOptions: [],
  },
  revision: 1,
  createdAt: 1,
  base: null,
  permissions: [],
  requests: [
    {
      id: requestId,
      text: "Review the routing changes and check the tests.",
      attachments: [],
      status: "completed",
    },
  ],
  blocks: [
    { type: "user", text: "Keep the reply in the same Claude conversation." },
    { type: "text", text: "The provider session ID now owns continuation. An account-specific path is an alias, not a reason to create a new conversation." },
    { type: "user", text: "Preserve my unfinished prompt when I return to this project." },
    { type: "text", text: "The draft belongs to the project until it is sent. Opening New again restores the text and its staged attachments." },
    { type: "user", text: "Check the composer and keyboard navigation." },
    { type: "tool", id: "test-command", toolKind: "execute", title: "Run composer tests", input: "{\"command\":\"npm run test:live-controls\"}", output: "All composer checks passed.", status: "completed" },
    { type: "text", text: "Attachment references remain part of the text. Their previews carry the remove buttons, and the turn navigator stays beside the transcript." },
    {
      type: "user",
      text: "Review the routing changes and check the tests.",
      requestId,
    },
    {
      type: "text",
      text: "The route handling is consistent. One missing case needs attention: an expired session should return to sign-in while preserving the requested destination.",
    },
  ],
  control: {
    activeBindingId: id,
    bindings: [],
    merges: [],
    transfers: [],
    actions: [],
  },
  nativeAgents: {
    limited: false,
    agents: [
      {
        bindingId: id,
        provider: "claude",
        nativeId: "working",
        title: "Check route recovery and session expiry",
        role: "Explore",
        state: {
          kind: "working",
          activity: "Reading the session guard and redirect tests",
        },
        observedAt: 1,
        usage: { tokens: 2450, toolUses: 6, durationMs: 23000 },
      },
      {
        bindingId: id,
        provider: "claude",
        nativeId: "done",
        title: "Review test coverage",
        state: {
          kind: "completed",
          summary:
            "The success and signed-out paths have coverage.\n\nThe expired-session path does not. Add a regression test that expires the session, opens a protected deep link, and verifies that signing in returns to the same destination.\n\nNo files were changed.",
        },
        observedAt: 1,
        usage: { tokens: 6210, toolUses: 11, durationMs: 54000 },
      },
      {
        bindingId: id,
        provider: "claude",
        nativeId: "failed",
        title: "Check browser behavior",
        state: {
          kind: "failed",
          error:
            "Browser connection ended before the redirect could be checked.",
        },
        observedAt: 1,
      },
    ],
  },
}
threadsStore.set({
  composerHarness: "claude",
  descriptors: fixtureHarnesses,
})
store.set({ messages: [], stream: null })
acpStore.set({ activeKey: id })
snapshot.blocks.push({
  type: "proposed-plan",
  id: "routing-plan",
  text: "# Route recovery\n\nPreserve the destination when an expired session sends the user to sign-in.\n\n## Implementation\n\n1. Keep the original URL while refreshing the session.\n2. Restore that URL after successful sign-in.\n3. Use the existing safe redirect validation.\n\n## Verification\n\nCover a protected deep link, an expired session, and an external redirect attempt.",
  status: "proposed",
})
mock.setLiveSnapshot(snapshot)
applyLiveSnapshot(snapshot)

/** No authentication, native launch or prompt delivery occurs in this fixture. */
export function fixtureAuthRecovery(harness: string) {
  if (!fixtureHarnesses.some((entry) => entry.provider === harness)) throw new Error("Unknown fixture harness")
  const next: LiveSnapshot = {
    ...snapshot,
    revision: (acpStore.get().conversations[id]?.revision ?? 0) + 1,
    session: { ...snapshot.session, harness, status: "failed", connection: "disconnected", error: "Native sign-in expired." },
    blocks: [],
    permissions: [],
    nativeAgents: undefined,
    requests: [{
      id: `auth-recovery-${harness}`, status: "failed", failure: "auth", error: "Native sign-in expired.",
      text: "Review the report [Attachment 1]", displayText: "Review the report [Attachment 1]",
      attachments: [{ name: "report.pdf", mimeType: "application/pdf", size: 123, path: "/fixture/report.pdf" }],
      nativeDelivery: { attemptId: "22222222-2222-4222-8222-222222222222", bindingId: id, ownerEpoch: "fixture", evidence: { kind: "accepted", source: "native-response" } },
    }],
  }
  threadsStore.set({ composerHarness: harness })
  mock.setLiveSnapshot(next)
  applyLiveSnapshot(next)
}
const quietBlocks = {
  "quiet-tool": { type: "tool", id: "quiet-build", toolKind: "execute", title: "npm run build", input: "{\"command\":\"npm run build\"}", output: "", status: "pending" },
  "quiet-reply": { type: "text", text: "The route guard keeps the destination, and the session refresh" },
} as const
const nativeScenes = {
  compacting: () => ({ activity: { kind: "compacting", since: Date.now() - 72_000 }, blocks: [] }),
  retrying: () => ({ activity: { kind: "retrying", attempt: 2, maxAttempts: 10, reason: "Overloaded (529)", since: Date.now() - 3_000, retryAt: Date.now() + 9_000 }, blocks: [] }),
  compacted: () => ({
    activity: undefined,
    blocks: [
      { type: "event", label: "Context compacted", detail: "Automatic · 182K → 24K tokens", body: "## Where things stand\n\nThe route guard now keeps the destination through sign-in. Remaining: the session-expiry deep link and its regression test.\n\n- `src/router/guard.ts` — keeps `returnTo`\n- `src/session/refresh.ts` — retries once before signing out" },
      { type: "event", label: "Model changed", detail: "claude-opus-4 → claude-sonnet-4 · after a refusal" },
      { type: "event", label: "Rate limited", detail: "Reached your 5-hour limit · resets 3:40 PM", tone: "warning" },
      { type: "event", label: "Turn failed", detail: "Server overloaded", body: "stream disconnected before completion: Our servers are currently overloaded. Please try again later.", tone: "error" },
      { type: "text", text: "Picking up from the summary: the deep link is next." },
    ],
  }),
} satisfies Record<string, () => { activity: LiveSnapshot["nativeActivity"]; blocks: LiveSnapshot["blocks"] }>
function publishNative(scene: keyof typeof nativeScenes) {
  const { activity, blocks } = nativeScenes[scene]()
  const next: LiveSnapshot = {
    ...snapshot,
    revision: (acpStore.get().conversations[id]?.revision ?? 0) + 1,
    session: { ...snapshot.session, status: "running", connection: "connected" },
    blocks: [...snapshot.blocks, ...blocks],
    activityAt: Date.now(),
    nativeActivity: activity,
    requests: [{ ...snapshot.requests[0]!, status: "dispatching" }],
  }
  mock.setLiveSnapshot(next)
  applyLiveSnapshot(next)
}
function publishQueue(phase: "starting" | "reasoning" | "responding" | keyof typeof quietBlocks) {
  const starting = phase === "starting"
  const quiet = phase === "quiet-tool" || phase === "quiet-reply" ? quietBlocks[phase] : undefined
  const next: LiveSnapshot = {
    ...snapshot,
    revision: (acpStore.get().conversations[id]?.revision ?? 0) + 1,
    session: {
      ...snapshot.session,
      status: starting ? "starting" : "running",
      connection: starting ? "starting" : "connected",
    },
    blocks: starting ? [] : [...snapshot.blocks, quiet ?? (phase === "reasoning" ? { type: "thinking", text: "Checking the route guard before changing session recovery." } : { type: "text", text: "Here is the final routing summary." })],
    activityAt: quiet ? Date.now() - (phase === "quiet-tool" ? 4 : 2) * 60_000 : Date.now(),
    requests: [
      {
        ...snapshot.requests[0]!,
        text: "Review the routing changes and check the tests.",
        status: starting ? "queued" : "dispatching",
      },
      ...(starting
        ? []
        : [
            {
              id: "33333333-3333-4333-8333-333333333333",
              text: "Also check keyboard navigation and focus after signing in.",
              attachments: [],
              status: "queued" as const,
            },
            {
              id: "44444444-4444-4444-8444-444444444444",
              text: "Keep the existing deep link when the session expires. Include a regression test.",
              attachments: [],
              status: "queued" as const,
            },
            {
              id: "55555555-5555-4555-8555-555555555555",
              text: "Give me a short summary of what changed.",
              attachments: [],
              status: "queued" as const,
            },
          ]),
    ],
  }
  mock.setLiveSnapshot(next)
  applyLiveSnapshot(next)
}
/**
 * One more turn after the fixture's own, in the states a turn's work is
 * drawn in: running several tools, running agents started together,
 * settled behind its fold, cut short when Mako quit, and writing a table.
 * Each is shaped the way a live Claude conversation reports it.
 */
const turnId = "66666666-6666-4666-8666-666666666666"
type TurnScene = "tools" | "parallel" | "parallel-settling" | "agents" | "settled" | "stopped" | "table" | "changed" | "changed-maybe" | "reopened"

/**
 * What the journal counted for the fixture's turn: the guard edited, a test
 * added and, with `maybe`, a note the person saved while it ran, which
 * nothing ties to the agent. `state` as the journal had it then.
 */
function turnRecord(now: number, maybe: boolean): TurnChanges {
  const ref = (fill: string) => `sha256:${fill.repeat(64)}`
  const files: TurnChanges["files"] = [
    { path: `${cwd}/src/router/guard.test.ts`, root: "r-fixture", relative: "src/router/guard.test.ts", kind: "create", own: { added: 31, removed: 0 }, before: null, after: ref("a"), entries: { first: 812, last: 812 } },
    { path: `${cwd}/src/router/guard.ts`, root: "r-fixture", relative: "src/router/guard.ts", kind: "modify", own: { added: 9, removed: 2 }, before: ref("b"), after: ref("c"), entries: { first: 809, last: 815 } },
  ]
  if (maybe) files.unshift({ path: `${cwd}/notes/routing.md`, root: "r-fixture", relative: "notes/routing.md", kind: "modify", maybe: { added: 3, removed: 0 }, before: ref("d"), after: ref("e"), entries: { first: 811, last: 811 } })
  return {
    version: TURN_CHANGES_VERSION,
    state: "settled",
    thread: "fixture-thread",
    turn: turnId,
    own: { files: 2, added: 40, removed: 2 },
    maybe: maybe ? { files: 1, added: 3, removed: 0 } : { files: 0, added: 0, removed: 0 },
    others: { files: 0, added: 0, removed: 0 },
    files,
    more: 0,
    journal: "5f1e2d3c-4b5a-4968-8776-655443322110",
    through: 816,
    at: now,
  }
}
function turnScene(scene: TurnScene, now: number): Pick<LiveSnapshot, "blocks" | "requests" | "session" | "nativeAgents"> {
  const tool = (id: string, name: string, input: Record<string, string>, status: string, at: number, output = "") => ({ type: "tool" as const, id, name, input: JSON.stringify(input), output, status, at, endedAt: status === "pending" ? undefined : at + 2_000 })
  const prompt = { type: "user" as const, text: "Fix the expired-session redirect and run the router tests.", requestId: turnId, at: now - (scene === "settled" ? 192_000 : scene === "stopped" ? 100_000 : 74_000) }
  const working = [
    { type: "thinking" as const, text: "**Finding the guard**\n\nThe redirect is decided in the route guard; the refresh path is where `returnTo` gets lost.", at: now - 70_000 },
    tool("read-guard", "Read", { file_path: `${cwd}/src/router/guard.ts` }, "completed", now - 66_000, "export function guard(route) { … }"),
    tool("grep-return", "Grep", { pattern: "returnTo", path: "src" }, "completed", now - 60_000, "src/router/guard.ts:14\nsrc/session/refresh.ts:31"),
    tool("read-refresh", "Read", { file_path: `${cwd}/src/session/refresh.ts` }, "completed", now - 52_000, "export async function refresh() { … }"),
    tool("edit-guard", "Edit", { file_path: `${cwd}/src/router/guard.ts`, old_string: "redirect(signIn)", new_string: "redirect(signIn, { returnTo })" }, "completed", now - 40_000),
    { type: "thinking" as const, text: "Now the router suite, to see the expired-session case pass.", at: now - 31_000 },
  ]
  const request = (status: LiveSnapshot["requests"][number]["status"], extra: Partial<LiveSnapshot["requests"][number]> = {}) => ({ id: turnId, text: prompt.text, attachments: [], status, ...extra })
  const running = { ...snapshot.session, status: "running" as const, connection: "connected" as const }
  const idle = { ...snapshot.session, status: "ready" as const, connection: "connected" as const }
  switch (scene) {
    case "tools":
      return {
        session: running,
        blocks: [...snapshot.blocks, prompt, ...working, tool("test-router", "Bash", { command: "npm test -- src/router" }, "pending", now - 28_000)],
        requests: [...snapshot.requests, request("dispatching")],
        nativeAgents: undefined,
      }
    case "parallel":
    case "parallel-settling": {
      // Three calls the model made at once, as the host saw them start; in "parallel-settling" the read has returned.
      const read = scene === "parallel-settling" ? "completed" : "pending"
      return {
        session: running,
        blocks: [
          ...snapshot.blocks,
          prompt,
          ...working,
          tool("suite", "Bash", { command: "npm test -- src/router src/session --reporter=dot && npm run lint -- src/router src/session" }, "pending", now - 24_000),
          tool("read-tests", "Read", { file_path: `${cwd}/src/router/guard.test.ts` }, read, now - 23_900, read === "pending" ? "" : "describe(\"guard\", () => { … })"),
          tool("grep-expiry", "Grep", { pattern: "sessionExpired|expiresAt", path: "src" }, "pending", now - 23_800),
        ],
        requests: [...snapshot.requests, request("dispatching")],
        nativeAgents: undefined,
      }
    }
    case "agents": {
      const agent = (id: string, description: string, subagent_type: string, status: string, at: number, output = "") => tool(id, "Task", { description, prompt: `${description}. Report what you find.`, subagent_type }, status, at, output)
      type Agent = NonNullable<LiveSnapshot["nativeAgents"]>["agents"][number]
      const entry = (toolId: string, title: string, state: Agent["state"], startedAt: number, settledAt?: number): Agent => {
        const agent: Agent = { bindingId: id, provider: "claude", nativeId: `native-${toolId}`, toolId, title, role: "Explore", work: "agent", observedAt: now, startedAt, state }
        if (settledAt !== undefined) agent.settledAt = settledAt
        return agent
      }
      return {
        session: running,
        blocks: [
          ...snapshot.blocks,
          prompt,
          tool("read-routes", "Read", { file_path: `${cwd}/src/router/routes.ts` }, "completed", now - 72_000, "export const routes = [ … ]"),
          { type: "thinking" as const, text: "Four independent questions: split them across agents.", at: now - 70_000 },
          agent("agent-routes", "Map every protected route", "Explore", "pending", now - 66_000),
          agent("agent-refresh", "Trace the session refresh", "Explore", "pending", now - 66_000),
          agent("agent-tests", "Find the redirect tests", "Explore", "completed", now - 66_000, "src/router/guard.test.ts covers sign-in and sign-out; nothing expires a session."),
          agent("agent-links", "Check deep link parsing", "Explore", "pending", now - 66_000),
        ],
        requests: [...snapshot.requests, request("dispatching")],
        nativeAgents: {
          limited: false,
          agents: [
            entry("agent-routes", "Map every protected route", { kind: "working", activity: "Reading src/router/routes.ts" }, now - 66_000),
            entry("agent-refresh", "Trace the session refresh", { kind: "working", activity: "Reading src/session/refresh.ts" }, now - 66_000),
            entry("agent-tests", "Find the redirect tests", { kind: "completed", summary: "guard.test.ts covers sign-in and sign-out" }, now - 66_000, now - 21_000),
            entry("agent-links", "Check deep link parsing", { kind: "working", activity: "Searching for parseDeepLink" }, now - 66_000),
          ],
        },
      }
    }
    case "settled":
      return {
        session: idle,
        blocks: [
          ...snapshot.blocks,
          prompt,
          ...working,
          tool("test-router", "Bash", { command: "npm test -- src/router" }, "completed", now - 28_000, "PASS src/router/guard.test.ts (12 tests)"),
          { type: "text" as const, text: "The guard now keeps `returnTo` when the session refresh fails, so signing in returns to the deep link. The router suite passes, including a new expired-session case.", at: now }
        ],
        requests: [...snapshot.requests, request("completed", { snapshots: { before: { kind: "ready", snapshot: { id: crypto.randomUUID(), scope: cwd, createdAt: now - 192_000, files: 2 } }, after: { kind: "ready", snapshot: { id: crypto.randomUUID(), scope: cwd, createdAt: now, files: 2 } } } })],
        nativeAgents: undefined,
      }
    case "changed":
    case "changed-maybe":
    case "reopened": {
      // Reopened: the process is gone and so are its checkpoints; the request's own record still draws the line.
      const reopened = scene === "reopened"
      return {
        session: reopened ? { ...idle, connection: "disconnected" as const } : idle,
        blocks: [
          ...snapshot.blocks,
          prompt,
          ...working,
          tool("write-test", "Write", { file_path: `${cwd}/src/router/guard.test.ts`, content: "describe(\"expired session\", …)" }, "completed", now - 34_000),
          tool("test-router", "Bash", { command: "npm test -- src/router" }, "completed", now - 28_000, "PASS src/router/guard.test.ts (13 tests)"),
          { type: "text" as const, text: "The guard now keeps `returnTo` when the session refresh fails (`src/router/guard.ts:14`), so signing in returns to the deep link. I added an expired-session case to `src/router/guard.test.ts`; the router suite passes.", at: now },
        ],
        requests: [...snapshot.requests, request("completed", {
          changes: turnRecord(now, scene === "changed-maybe"),
          ...(!reopened && { snapshots: { before: { kind: "ready" as const, snapshot: { id: crypto.randomUUID(), scope: cwd, createdAt: now - 192_000, files: 2 } }, after: { kind: "ready" as const, snapshot: { id: crypto.randomUUID(), scope: cwd, createdAt: now, files: 2 } } } }),
        })],
        nativeAgents: undefined,
      }
    }
    case "stopped":
      return {
        session: idle,
        blocks: [...snapshot.blocks, prompt, ...working, { ...tool("test-router", "Bash", { command: "npm test -- src/router" }, "canceled", now - 28_000, "RUNS src/router/guard.test.ts"), unfinished: true as const }],
        requests: [...snapshot.requests, request("interrupted", { interruption: { reason: "host-quit", at: now, stopped: ["npm run dev -- --port 5173", "npm run test:watch -- src/router"] } })],
        nativeAgents: undefined,
      }
    case "table":
      return {
        session: running,
        blocks: [
          ...snapshot.blocks,
          prompt,
          { type: "text" as const, text: "Here is where each path stands:\n\n| Path | Covered | Result |\n| --- | --- | --- |\n| Sign-in | Yes | Returns to the link |\n| Sign-out | Yes | Clears the session |\n| Expired sess", at: now },
        ],
        requests: [...snapshot.requests, request("dispatching")],
        nativeAgents: undefined,
      }
  }
}
function publishTurn(scene: TurnScene) {
  const next: LiveSnapshot = { ...snapshot, revision: (acpStore.get().conversations[id]?.revision ?? 0) + 1, activityAt: Date.now(), nativeActivity: undefined, ...turnScene(scene, Date.now()) }
  mock.setLiveSnapshot(next)
  applyLiveSnapshot(next)
}
/**
 * The turn ended and the provider still runs work it will wake on: a
 * background command, a subagent, a monitor, a housekeeping watcher, and a
 * command that already settled, shaped like Claude Code's own task events.
 */
function publishBackground() {
  const now = Date.now()
  const entry = (nativeId: string, fields: Partial<NonNullable<LiveSnapshot["nativeAgents"]>["agents"][number]>) => ({
    bindingId: id, provider: "claude", nativeId, title: nativeId, observedAt: now, background: true, state: { kind: "working" as const }, ...fields,
  })
  const next: LiveSnapshot = {
    ...snapshot,
    revision: (acpStore.get().conversations[id]?.revision ?? 0) + 1,
    session: { ...snapshot.session, status: "ready", connection: "connected", backgroundTasks: 3 },
    blocks: [...snapshot.blocks, { type: "text", text: "The build and the test watcher run in the background; I'll report back when they finish." }],
    nativeAgents: {
      limited: false,
      agents: [
        entry("build", { title: "Build the desktop app", work: "command", detail: "npm run build:electron", stoppable: true, startedAt: now - 72_000, source: "claude task_started local_bash" }),
        entry("explore", { title: "Check route recovery and session expiry", work: "agent", role: "Explore", stoppable: true, startedAt: now - 41_000, state: { kind: "working", activity: "Reading the session guard and redirect tests" }, usage: { toolUses: 7, tokens: 18_400 }, source: "claude task_started local_agent" }),
        entry("watch", { title: "Watch the test runner", work: "monitor", detail: "npm run test:watch | grep --line-buffered FAIL", stoppable: true, startedAt: now - 12_000, source: "claude task_started local_bash" }),
        entry("watcher", { title: "Live update watcher", work: "monitor", ambient: true, startedAt: now - 300_000, source: "claude background_tasks_changed monitor" }),
        entry("lint", { title: "Lint the changed files", work: "command", detail: "npm run lint -- src/router", startedAt: now - 95_000, settledAt: now - 61_000, state: { kind: "completed", summary: "Exited with code 0" }, output: "> mako@0.0.1 lint\n> eslint src/router\n\n✔ No problems found in 14 files" }),
      ],
    },
    requests: [{ ...snapshot.requests[0]!, status: "completed" }],
  }
  mock.setLiveSnapshot(next)
  applyLiveSnapshot(next)
}
/**
 * What one subagent's progress costs the Agents panel with 50 entries: each
 * batch moves one entry, as the host sends it (the whole roster, every
 * object new). `reconciled` applies batches the way the window does;
 * otherwise each batch replaces the roster outright, the baseline.
 */
const agentsProfile = { commits: 0, ms: 0, each: new Array<number>() }
const chatProfile = { commits: 0, ms: 0, each: new Array<number>() }
const medianOf = (values: readonly number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0
const BENCH_HARNESSES = ["claude", "cursor", "codex", "grok", "opencode", "devin"]
/** `detached`: every entry a child Thread (`childEntry`'s shape) on one of six harnesses, as `agents_start`'s are. */
async function backgroundBench(reconciled: boolean, entries = 50, batches = 120, detached = false) {
  const now = Date.now()
  const agents = Array.from({ length: entries }, (_, index) => detached
    ? {
        bindingId: CHILDREN_BINDING, provider: BENCH_HARNESSES[index % BENCH_HARNESSES.length]!, nativeId: `mako-child:bench-${index}`, title: `Child ${index}`, work: "agent" as const,
        background: true, stoppable: true, startedAt: now - index * 1_000, observedAt: now, state: { kind: "working" as const, activity: "Starting" },
        child: { thread: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`, origin: "started" as const, nativeId: `bench-${index}`, path: `/bench/${index}.jsonl` },
      }
    : {
        bindingId: id, provider: "claude", nativeId: `task-${index}`, title: `Background task ${index}`, work: index % 3 ? "command" as const : "agent" as const,
        background: true, stoppable: true, startedAt: now - index * 1_000, observedAt: now, state: { kind: "working" as const, activity: "Starting" },
      })
  let roster: NonNullable<LiveSnapshot["nativeAgents"]> = { limited: false, agents }
  applyLiveSnapshot({ ...snapshot, revision: (acpStore.get().conversations[id]?.revision ?? 0) + 1, session: { ...snapshot.session, status: "ready", backgroundTasks: entries }, nativeAgents: roster })
  await new Promise((resolve) => setTimeout(resolve, 200))
  agentsProfile.commits = 0
  agentsProfile.ms = 0
  agentsProfile.each = []
  chatProfile.commits = 0
  chatProfile.ms = 0
  chatProfile.each = []
  for (let batch = 0; batch < batches; batch++) {
    roster = { ...roster, agents: roster.agents.map((agent, index) => index === 7 ? { ...agent, observedAt: now + batch + 1, state: { kind: "working" as const, activity: `Step ${batch}` }, usage: { toolUses: batch } } : agent) }
    const wire = NativeAgentRosterSchema.parse(JSON.parse(JSON.stringify(roster)))
    const revision = (acpStore.get().conversations[id]?.revision ?? 0) + 1
    if (reconciled) applyLiveBatch({ id, revision, updates: [], nativeAgents: wire })
    else updateLive(id, (conversation) => ({ ...conversation, nativeAgents: wire }))
    await new Promise((resolve) => requestAnimationFrame(resolve))
  }
  return {
    reconciled, entries, batches, detached, commits: agentsProfile.commits, renderMs: Math.round(agentsProfile.ms * 10) / 10, perBatchMs: Math.round(agentsProfile.ms / batches * 100) / 100,
    chatCommits: chatProfile.commits, chatPerBatchMs: Math.round(chatProfile.ms / batches * 100) / 100,
    medianMs: Math.round(medianOf(agentsProfile.each) * 100) / 100, chatMedianMs: Math.round(medianOf(chatProfile.each) * 100) / 100,
    longestMs: Math.round(Math.max(0, ...agentsProfile.each) * 100) / 100, chatLongestMs: Math.round(Math.max(0, ...chatProfile.each) * 100) / 100,
  }
}
Object.assign(window, { makoBackgroundBench: backgroundBench })
const statusMarks: { label: string; status: ThreadStatus }[] = [
  { label: "Working", status: { kind: "working", since: 1 } },
  { label: "Waiting on background work", status: { kind: "background", count: 3 } },
  { label: "Answer ready", status: { kind: "review", at: 1, unread: true } },
]
const formattingPrompt = "- **85** still have no usable office street candidate.\n\n\n\n\nNo way dude. This is fucking not possible. We have to figure this out. Either the office address or sometimes the office address, maybe also their first address where they incorporated, or whatever it is. California must have that address or Delaware or something. They must have that address. We should get that shit. Come on man"

Object.assign(window, { makoActivityBenchmark: () => {
  const canvas = document.createElement("canvas")
  canvas.width = 128
  canvas.height = 128
  const context = canvas.getContext("2d")
  if (!context) throw new Error("No 2D canvas")
  return ([20, 64] as const).flatMap((size) => (["working", "solving", "searching", "weaving", "shaping", "composing", "connecting"] as const).map((state) => {
    canvas.width = size * 2
    canvas.height = size * 2
    const preset = resolvePreset(state, size)
    const samples: number[] = []
    for (let index = 0; index < 120; index++) {
      const start = performance.now()
      context.setTransform(2, 0, 0, 2, 0, 0)
      context.clearRect(0, 0, size, size)
      MODE_DRAWS[preset.mode](context, size, index / 30, true, preset.opts)
      samples.push(performance.now() - start)
    }
    samples.sort((a,b) => a-b)
    return { state, size, meanMs: samples.reduce((a,b) => a+b, 0) / samples.length, p95Ms: samples[114] }
  }))
}})

export function Fixture() {
  const [narrow, setNarrow] = useState(false)
  if (new URLSearchParams(location.search).has("motion")) return (
    <main id="activity-gallery" className="mx-auto max-w-content p-8">
      <h1 className="mb-6 text-title font-semibold">Activity states</h1>
      <div className="grid grid-cols-3 gap-6">
        {([ ["reasoning","Reasoning"], ["searching","Searching / reading"], ["executing","Running tools"], ["editing","Editing"], ["responding","Responding"], ["connecting","Connecting"], ["waiting","Needs approval"], ["failed","Failed"], ["complete","Complete"] ] as const).map(([state,label]) => (
          <div key={state} className="flex flex-col items-center gap-2 border border-hairline p-4 text-ui"><ActivityMark state={state} size={64} /><span>{label}</span></div>
        ))}
      </div>
    </main>
  )
  if (new URLSearchParams(location.search).has("format")) return (
    <TooltipProvider>
      <main id="prompt-format" data-source={formattingPrompt} className="mx-auto max-w-content p-8">
        <Exchange exchange={{id:"format-prompt", prompt:{id:"format-prompt",role:"user",blocks:[{type:"text",text:formattingPrompt}]},response:[],system:[]}} />
      </main>
    </TooltipProvider>
  )
  return (
    <TooltipProvider>
      <WorkspaceFocusContext
        value={{
          identity: `live:${id}`,
          cwd,
          title: snapshot.session.title,
          ready: true,
        }}
      >
        <div className="flex h-screen flex-col bg-surface">
          <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-hairline px-4 py-2 text-label text-faint">
            <span>{new URLSearchParams(location.search).has("native") ? "Development UI · real native provider session" : "Isolated live workflow fixture · no agent is started"}</span>
            <HotIndicator />
            <button
              className="pressable border border-hairline px-2 py-1"
              onClick={() => publishQueue("starting")}
            >
              First message startup
            </button>
            <button
              className="pressable border border-hairline px-2 py-1"
              onClick={() => {
                const receipt = preserveSendingDraft({
                  key: id,
                  text: "Recover the interrupted paragraph without replacing my new draft.",
                  attachments: [],
                })
                if (receipt) interruptSendingDraft(receipt)
              }}
            >
              Interrupted send
            </button>
            <button
              className="pressable border border-hairline px-2 py-1"
              data-fixture="running"
              onClick={() => publishQueue("reasoning")}
            >
              Working with queue
            </button>
            <button className="pressable border border-hairline px-2 py-1" data-fixture="responding" onClick={() => publishQueue("responding")}>Streaming reply</button>
            <button className="pressable border border-hairline px-2 py-1" data-fixture="quiet-tool" onClick={() => publishQueue("quiet-tool")}>Quiet tool</button>
            <button className="pressable border border-hairline px-2 py-1" data-fixture="quiet-reply" onClick={() => publishQueue("quiet-reply")}>Quiet reply</button>
            {(["compacting", "retrying", "compacted"] as const).map((scene) => (
              <button key={scene} className="pressable border border-hairline px-2 py-1" data-fixture={scene} onClick={() => publishNative(scene)}>
                {{ compacting: "Compacting", retrying: "Retrying", compacted: "Provider markers" }[scene]}
              </button>
            ))}
            <button className="pressable border border-hairline px-2 py-1" data-fixture="background" onClick={publishBackground}>Background work</button>
            {(["tools", "parallel", "parallel-settling", "agents", "settled", "stopped", "table", "changed", "changed-maybe", "reopened"] as const).map((scene) => (
              <button key={scene} className="pressable border border-hairline px-2 py-1" data-fixture={`turn-${scene}`} onClick={() => publishTurn(scene)}>
                {{ tools: "Several tools", parallel: "Calls at once", "parallel-settling": "One call of several done", agents: "Agents together", settled: "Settled turn", stopped: "Stopped turn", table: "Writing a table", changed: "Turn's changes", "changed-maybe": "Changes, some not sure whose", reopened: "Reopened turn" }[scene]}
              </button>
            ))}
            <span data-fixture="status-marks" className="flex items-center gap-3">
              {statusMarks.map(({ label, status }) => (
                <span key={label} className="flex items-center gap-1 bg-fill-hover px-2 py-0.5 text-ui text-foreground/85">
                  {label}
                  <ThreadMark status={status} harness="claude" />
                </span>
              ))}
            </span>
            <span data-fixture="spinner" className="flex items-center gap-1 bg-fill-hover px-2 py-0.5 text-ui text-foreground/85">
              Starting
              <Spinner className="size-3.5" />
            </span>
            <span data-fixture="skeleton" className="flex items-center">
              <Skeleton className="h-2 w-24" />
            </span>
            <button
              className="pressable border border-hairline px-2 py-1"
              onClick={() => setNarrow((value) => !value)}
            >
              {narrow ? "Wide layout" : "Narrow layout"}
            </button>
          </div>
          <div
            className={`mx-auto flex min-h-0 w-full flex-1 ${narrow ? "max-w-[760px]" : "max-w-[1280px]"}`}
          >
            <main className="flex min-w-0 flex-1 flex-col">
              <HostConnectionNotice />
              <Profiler id="chat" onRender={(_, __, actual) => { chatProfile.commits += 1; chatProfile.ms += actual; chatProfile.each.push(actual) }}>
                <AcpPanel />
                <Composer />
              </Profiler>
            </main>
            <aside
              className={`min-h-0 shrink-0 border-l border-hairline ${narrow ? "w-80" : "w-96"}`}
              aria-label="Agents companion"
            >
              <Profiler id="agents" onRender={(_, __, actual) => { agentsProfile.commits += 1; agentsProfile.ms += actual; agentsProfile.each.push(actual) }}>
                <AgentsPanel />
              </Profiler>
            </aside>
          </div>
        </div>
        <Toaster />
      </WorkspaceFocusContext>
    </TooltipProvider>
  )
}
createRoot(document.getElementById("root")!).render(<Fixture />)

// Share the exact instances the fixture renders, including on a Vite app with HMR timestamps.
export { store }
export { runGitRemote } from "@/state/git-push"
export { gitConflictAttachment } from "@/state/git-conflicts"
export { githubStore } from "@/state/github"
