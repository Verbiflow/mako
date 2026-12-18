import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import type { RequestPermissionRequest, SessionUpdate } from "@agentclientprotocol/sdk"
import { z } from "zod"
import { DevinPlans } from "@mako/host/harnesses/devin/plans"

/**
 * Devin's Build keeps the access Plan replaced where Devin offers a build option for it (`DevinPlans.approval`): from
 * Full access it goes on at `plan_bypass`, not `plan_accept_edits`, which left a Full session asking at every command.
 * Read from the captured plan session (`fixtures/native-decoding/devin/plan-mode.json`).
 *
 *   npx tsx scripts/test-devin-plan-build.ts
 */
const StepSchema = z.object({ message: z.object({ method: z.string().optional(), request: z.string().optional(), params: z.looseObject({}) }).loose() }).loose()
/** The parts of ACP's permission request the plan decoder reads. */
const PermissionRequestSchema = z.object({
  sessionId: z.string(),
  toolCall: z.looseObject({ toolCallId: z.string() }),
  options: z.array(z.object({ optionId: z.string(), name: z.string(), kind: z.enum(["allow_once", "allow_always", "reject_once", "reject_always"]) })),
}).loose()
const fixture = z.object({ steps: z.array(StepSchema) }).loose().parse(JSON.parse(readFileSync(new URL("./fixtures/native-decoding/devin/plan-mode.json", import.meta.url), "utf8")))

/** The fixture's plan decoded up to its approval request, asked as it would be from `planReturn`. */
function approve(planReturn?: "full" | "edits" | "auto" | "chat", only?: readonly string[]): string | undefined {
  const plans = new DevinPlans()
  for (const { message } of fixture.steps) {
    if (message.method === "session/update") {
      // SAFETY: recorded from the live wire, which the SDK's schema admitted; the decoder reads only what it knows.
      const params = message.params as { update: SessionUpdate; sessionId: string }
      plans.update(params.update, params.sessionId)
    }
    if (message.request === "session/request_permission") {
      const request: RequestPermissionRequest = PermissionRequestSchema.parse(message.params)
      const offered = only ? { ...request, options: request.options.filter((option) => only.includes(option.optionId) || option.kind === "reject_once") } : request
      return plans.approval(offered, planReturn)?.approve
    }
  }
  return undefined
}

assert.equal(approve("full"), "plan_bypass", "Full access goes on at Full access")
assert.equal(approve("edits"), "plan_accept_edits")
assert.equal(approve(undefined), "plan_accept_edits", "no level known: Devin's default, as before")
assert.equal(approve("auto"), "plan_accept_edits", "Devin has no build that goes on at Smart: building needs edits")
assert.equal(approve("chat"), "plan_accept_edits")
assert.equal(approve("full", ["plan_accept_edits"]), "plan_accept_edits", "an option Devin didn't offer isn't answered")
console.log("PASS: Devin's Build keeps the access Plan replaced where Devin offers it")
