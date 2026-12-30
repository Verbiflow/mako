import { z } from "zod"
import { MAKO_THREAD_SERVER } from "../../contracts/mcp-reach.js"
import { WORKFLOW_INSTEAD, type NativeSpawnTools } from "../../contracts/native-routing.js"

/** A `swarm` call as routing reads it, each field apart: its action, and how many workers an `add` starts (`n` copies, or one per task). */
const SwarmCall = z.lazy(() => z.object({
  action: z.string().optional().catch(undefined),
  n: z.coerce.number().int().positive().optional().catch(undefined),
  tasks: z.array(z.unknown()).optional().catch(undefined),
}).catch({}))

/** The swarm's actions that start no agent (1.5.22's enum but `add`): any other, one a later build adds too, counts as a spawn. */
const SWARM_KEEPS = new Set(["status", "models", "model", "kill", "title"])

/** What a refused `swarm add` adds to the refusal: its count as Mako's calls, each worker's task its brief. */
function swarmInstead(workers: number): string {
  return `A swarm of ${workers} is ${workers === 1 ? "one agents_start call" : `${workers} agents_start calls`}, each worker's brief and task its brief.objective; their reports wake you, as a post to @coordinator would.`
}

const AGY_WORKFLOW_INSTEAD = `${WORKFLOW_INSTEAD} A script that starts no agent runs as well with run_command (python3).`

/**
 * agy's tools that can start agents, as its hooks name them, and Mako's `agents_start` as agy names an MCP tool; its
 * `send_message`, which only messages its own agents, refused naming `agents_send`. Each
 * call that starts one is refused on every Thread with Mako's tools (its subagents' and workers' too, which post to
 * the same conversation). Read on agy 1.5.22 in a scratch home against the scripted
 * model (`test:native-routing-live`, 2026-12-02):
 * - `invoke_subagent` starts one subagent, which holds its turn until it reports (the `subagent` and `subagent-wake` pairs).
 * - `swarm` `add` starts a worker, `n` of them, or one per `tasks` entry: each a subagent of the caller, briefed on the
 *   swarm's board, that posts to @coordinator to wake it. `status`, `models`, `model`, `kill` and `title` start none;
 *   any other action counts as `add`.
 * - `run_workflow` runs a Python script whose `agent`, `parallel` and `pipeline` start agents (main agents of their
 *   own, with every tool the caller has). It can't call tools (`call_tool` isn't defined on Mako's launch), and the
 *   commands it runs reach no hook, so a script that starts no agent is one `run_command` runs as well, held and routed.
 */
export const AGY_SPAWNS: NativeSpawnTools = {
  start: `mcp_${MAKO_THREAD_SERVER}_agents_start`,
  // Its prompt teaches `send_message` to a subagent's conversation ID. With none of its own here, its model still
  // reached for it to pass the person's correction to a Fin (`fin:payments`, `eval:orch-tools:live` on 1.5.22, 2026-12-04).
  messages: { tools: ["send_message"], send: `mcp_${MAKO_THREAD_SERVER}_agents_send` },
  // A single DurationSeconds timer holds this turn. A cron or daemon can wake the model on its own.
  // Listing and stopping existing timers use manage_task and stay available on resume.
  schedules: {
    create: `mcp_${MAKO_THREAD_SERVER}_automation`,
    tools: {
      schedule: ({ CronExpression, IsDaemon, MaxIterations }) =>
        Boolean(CronExpression || IsDaemon || (typeof MaxIterations === "number" && MaxIterations > 1)),
    },
  },
  tools: {
    invoke_subagent: () => ({}),
    swarm: (input) => {
      const call = SwarmCall.parse(input)
      return call.action !== undefined && SWARM_KEEPS.has(call.action) ? undefined : { instead: swarmInstead(call.tasks?.length || call.n || 1) }
    },
    run_workflow: () => ({ instead: AGY_WORKFLOW_INSTEAD }),
  },
}
