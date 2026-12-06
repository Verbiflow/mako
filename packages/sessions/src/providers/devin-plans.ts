import type { SessionUpdate } from "@agentclientprotocol/sdk"
import { z } from "zod"
import type { AcpPlanDecoder } from "../acp-decoder.js"
import type { LiveUpdate } from "../live-content.js"

/**
 * Devin's plan mode, read from devin 3000.10.23's saved sessions and binary.
 * The agent writes the plan with `write_plan`, which Devin renders to
 * `~/.devin/plans/plan-<id>.md` and reports as an edit tool call marked
 * `cognition.ai/isPlanFileEdit` whose diff holds the whole file, headed by
 * front matter. It may rewrite the plan several times, then calls
 * `exit_plan_mode` (kind `switch_mode`, marked `cognition.ai/isExitPlan`
 * with the plan file's path), which asks permission. Its binary knows the
 * build choices `plan_normal`, `plan_accept_edits` and `plan_bypass`.
 *
 * Captured 2026-09-30 through Mako (`devin/plan-approved.json`): the
 * permission request's tool call carries only the `exit_plan_mode` call's
 * id, so the plan is found through that call; a session started in Plan was
 * offered `plan_accept_edits`, `plan_bypass` and `reject_once`; and the
 * approval is followed by `current_mode_update` to the chosen mode. The CLI
 * keeps each call's ACP JSON in `tool_call_state`, so its saved sessions
 * read the same. From 3000.12.17 it marks only the call `isPlanFileEdit`, not
 * the update that carries the diff, so the plan is found by the call's id.
 *
 * The live decoder (`packages/host/src/harnesses/devin/plans.ts`) and both history
 * readers track plans here, so a card has one id and one text everywhere.
 */
export const DEVIN_PLAN_APPROVE = ["plan_accept_edits", "plan_normal", "plan_bypass"] as const

/** Devin heads the plan file with its agent, session and creation time. */
const FRONT_MATTER = /^---\r?\n[\s\S]*?\r?\n---\r?\n/

const DiffSchema = z.lazy(() => z.object({ type: z.literal("diff"), path: z.string(), newText: z.string() }))
const PlanFileEditSchema = z.lazy(() => z.object({
  toolCallId: z.string(),
  content: z.array(z.json()).nullish(),
  _meta: z.object({ "cognition.ai/isPlanFileEdit": z.literal(true) }),
}).transform(({ toolCallId, content }) => ({
  kind: "plan-edit" as const,
  toolCallId,
  diff: content?.map((part) => DiffSchema.safeParse(part)).find((part) => part.success)?.data,
})))
/** The `_meta` of Devin's `exit_plan_mode` call and of the permission request it raises. */
export const DevinExitPlanMetaSchema = z.lazy(() => z.object({
  "cognition.ai/isExitPlan": z.literal(true),
  "cognition.ai/planFilePath": z.string(),
}))
const ExitPlanSchema = z.lazy(() => z.object({
  toolCallId: z.string(),
  rawInput: z.object({ plan: z.string().optional() }).nullish(),
  _meta: DevinExitPlanMetaSchema,
}).transform(({ toolCallId, rawInput, _meta }) => ({
  kind: "plan-exit" as const,
  toolCallId,
  path: _meta["cognition.ai/planFilePath"],
  text: rawInput?.plan?.trim() ?? "",
})))
/** An update carrying a diff, marked or not: a plan file's when its call was (`DevinPlanTracker.edits`). */
const DiffUpdateSchema = z.lazy(() => z.object({ toolCallId: z.string(), content: z.array(z.json()) }).transform(({ toolCallId, content }) => ({
  kind: "diff" as const,
  toolCallId,
  diff: content.map((part) => DiffSchema.safeParse(part)).find((part) => part.success)?.data,
})).refine((update) => update.diff !== undefined))
const ToolEndSchema = z.lazy(() => z.object({ toolCallId: z.string(), status: z.enum(["completed", "failed"]) })
  .transform(({ toolCallId }) => ({ kind: "tool-end" as const, toolCallId })))

/** An ACP `tool_call` or `tool_call_update`, live or saved, as far as plans need it. */
export const DevinPlanCallSchema = z.lazy(() => z.union([PlanFileEditSchema, ExitPlanSchema, DiffUpdateSchema, ToolEndSchema]))
export type DevinPlanCall = z.infer<typeof DevinPlanCallSchema>
/** Most calls are none of these, and a failed `safeParse` builds an `Error` each time. */
const PlanCallRead = DevinPlanCallSchema.optional().catch(undefined)

export interface DevinProposedPlan {
  id: string
  text: string
}

/** One session's plans, fed its ACP tool calls and their updates in order. */
export class DevinPlanTracker {
  /** Each plan file's card while it is being proposed; an ended `exit_plan_mode` closes it. */
  private readonly open = new Map<string, string>()
  /** Each running `exit_plan_mode` call's plan file. */
  private readonly exits = new Map<string, string>()
  /** The calls marked `isPlanFileEdit`, whose later diffs are the plan's. */
  private readonly edits = new Set<string>()
  /** Each card's text as last proposed: a diff sent again with the same plan proposes nothing. */
  private readonly said = new Map<string, string>()

  /** The plan a tool call or update proposes, or revises under the same card. */
  observe(call: DevinPlanCall | undefined, sessionId: string): DevinProposedPlan | undefined {
    switch (call?.kind) {
      case "plan-edit":
        this.edits.add(call.toolCallId)
        return call.diff ? this.plan(call.diff.path, `devin:${sessionId}:${call.toolCallId}`, call.diff.newText) : undefined
      case "diff": {
        if (!this.edits.has(call.toolCallId) || !call.diff) return undefined
        const card = this.open.get(call.diff.path)
        if (card !== undefined && this.said.get(card) === call.diff.newText.replace(FRONT_MATTER, "")) return undefined
        return this.plan(call.diff.path, `devin:${sessionId}:${call.toolCallId}`, call.diff.newText)
      }
      case "plan-exit":
        this.exits.set(call.toolCallId, call.path)
        // A plan written without `write_plan` reaches Mako only as the call's own copy.
        return this.open.has(call.path) || !call.text ? undefined : this.plan(call.path, `devin:${sessionId}:${call.toolCallId}`, call.text)
      case "tool-end": {
        const path = this.exits.get(call.toolCallId)
        if (path === undefined) return undefined
        this.exits.delete(call.toolCallId)
        this.open.delete(path)
        return undefined
      }
      default:
        return undefined
    }
  }

  /** The card an `exit_plan_mode` permission builds: by the call it answers, else the plan file it names. */
  building(toolCallId: string, planFilePath: string | undefined): string | undefined {
    const path = this.exits.get(toolCallId) ?? planFilePath
    return path === undefined ? undefined : this.open.get(path)
  }

  private plan(path: string, id: string, text: string): DevinProposedPlan {
    const card = this.open.get(path) ?? id
    this.open.set(path, card)
    const plan = { id: card, text: text.replace(FRONT_MATTER, "") }
    this.said.set(card, plan.text)
    return plan
  }
}

/** Devin's proposed plans from its updates, live and from its IDE journal; the live client adds the approval. */
export class DevinPlanUpdates implements AcpPlanDecoder {
  protected readonly tracker = new DevinPlanTracker()

  update(update: SessionUpdate, sessionId: string): LiveUpdate[] {
    if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") return []
    const plan = this.tracker.observe(PlanCallRead.parse(update), sessionId)
    return plan ? [{ kind: "proposed-plan", id: plan.id, text: plan.text, status: "proposed", replace: true }] : []
  }
}
