import { z } from "zod"
import { MAKO_THREAD_SERVER } from "../../contracts/mcp-reach.js"
import type { NativeSpawnTools } from "../../contracts/native-routing.js"

/** A `swarm` call as routing reads it, each field apart: its action, and how many workers an `add` starts (`n` copies, or one per task). */
const SwarmCall = z.object({
  action: z.string().optional().catch(undefined),
  n: z.coerce.number().int().positive().optional().catch(undefined),
  tasks: z.array(z.unknown()).optional().catch(undefined),
}).catch({})

/** The swarm's actions that start no agent (1.5.22's enum but `add`): any other, one a later build adds too, counts as a spawn. */
const SWARM_KEEPS = new Set(["status", "models", "model", "kill", "title"])

/** What an Apex hears for a refused `swarm add`: the same workers as Mako's calls, all in this turn. */
function swarmInstead(workers: number): string {
  const calls = workers === 1 ? "one agents_start call" : `${workers} agents_start calls in this one turn, one per worker`
  return `A swarm of ${workers} is ${calls}: brief.objective the worker's brief (with its task), brief.doneWhen what done looks like, touches the files it will edit, and a workspace for one that edits beside the others. Their reports wake you, as a post to @coordinator would.`
}

const WORKFLOW_INSTEAD = "A workflow's agents are agents_start calls: start the independent ones (a parallel's items) in this one turn, each with the files it will edit in touches, and one that needs another's result (a pipeline's next stage) with after; their reports wake you, and you put their results together. A script that starts no agent runs as well with run_command (python3)."

/**
 * agy's tools that can start agents, as its hooks name them, and Mako's `agents_start` as agy names an MCP tool. Each
 * call that starts one is an ordinary spawn: an Apex's (its subagents' and workers' too, which post to the same
 * conversation) is refused, an ordinary Thread's goes. Read on agy 1.5.22 in a scratch home against the scripted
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
  tools: {
    invoke_subagent: () => ({}),
    swarm: (input) => {
      const call = SwarmCall.parse(input)
      return call.action !== undefined && SWARM_KEEPS.has(call.action) ? undefined : { instead: swarmInstead(call.tasks?.length || call.n || 1) }
    },
    run_workflow: () => ({ instead: WORKFLOW_INSTEAD }),
  },
}
