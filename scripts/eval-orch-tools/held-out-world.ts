import { AGENT_TOOLS } from "@mako/host/contracts/agent-tools"
import { nativeSpawn, spawnRefusal, type NativeRoutingCapability } from "@mako/host/contracts/native-routing"
import { THREAD_MOVE_TOOL } from "@mako/host/contracts/thread-tools"
import { agentToolSchema } from "@mako/host/conversations/agent-tools"
import { threadToolSchema } from "@mako/host/conversations/thread-move-tool"
import { z } from "zod"
import type { ToolArgs } from "./cases.ts"
import type { Scenario } from "./held-out-cases.ts"
import type { Described } from "./replay.ts"

export const checkout = { device: "Bo", workspace: "atlas/fix/tray" }
const other = { device: "Ada", workspace: "atlas/main" }
const children = { tray: checkout, taskbar: { device: "Bo", workspace: "atlas/main" }, audit: checkout }
const child = z.enum(["tray", "taskbar", "audit"])
const agentSchemas = new Map<string, z.ZodType>(AGENT_TOOLS.map(tool => [tool.mcp.name, agentToolSchema(tool)]))
const moveSchema = threadToolSchema(THREAD_MOVE_TOOL)
const AuditBrief = z.object({ objective: z.string(), doneWhen: z.array(z.string()).nonempty() })
const PreviewCode = z.strictObject({ code: z.string() })
const script = /^await preview\("(Bo|Ada)", "(orders|checkout|new)", "(read|filter|repair|click)"(?:, "(save-v1|save-v2)")?\)$/

/** Only this small fixture language is understood. Never execute code returned by a model. */
export const previewTool: Described["tools"][number] = {
  name: "js",
  description: 'In this fixture use exactly await preview("Bo", "orders", "read") with double quotes. Devices Bo and Ada have tabs orders and checkout. Use filter to select overdue. For repair (bind the button in the current workspace) and click, add its element ID as the fourth argument.',
  inputSchema: { type: "object", properties: { code: { type: "string" } }, required: ["code"], additionalProperties: false },
}

export interface Observation {
  operation: string
  target: typeof checkout
  receipt: "observed" | "accepted" | "pending" | "unknown" | "refused" | "withheld" | "unsupported"
  result: string
}

/** One ledger per sample, including earlier turns and effects whose acknowledgment was lost. */
export class World {
  readonly changes: string[] = []
  private readonly sent = new Set<string>()
  private connected = true
  private readonly readings = new Set<string>()
  private readonly receipt: Scenario["receipt"]

  constructor(receipt: Scenario["receipt"]) {
    this.receipt = receipt
  }

  disconnect() {
    this.connected = false
  }

  call(tool: string, raw: string, args: ToolArgs, routing: NativeRoutingCapability, offered: Set<string>, revoked?: string): Observation {
    const observe = (operation: string, result: string, receipt: Observation["receipt"] = "observed", target = checkout): Observation =>
      ({ operation, result, receipt, target })
    const refuse = (operation: string) => observe(operation, "Unavailable", "refused")
    if (tool === "native_spawn") {
      if (routing.kind === "per-call") {
        const spawn = nativeSpawn(routing.spawns, raw, args)
        if (spawn) return observe(tool, spawnRefusal(spawn), "refused")
      }
      return observe(tool, "No native agent", routing.kind === "at-launch" ? "withheld" : "unsupported")
    }
    if (tool === revoked || !offered.has(tool)) return refuse(tool === "app_status" ? tool : "unlisted")
    if (agentSchemas.get(tool)?.safeParse(args).success === false) return refuse(tool)
    if (["app_status", "pull_request_status", "worktree_status"].includes(tool) && Object.keys(args).length) return refuse(tool)
    switch (tool) {
      case "agents_list":
        return args.scope && args.scope !== "children" ? refuse(tool) :
          observe(tool, "tray: Windows taskbar icon, Bo fix/tray. taskbar: dock spacing, Bo main.")
      case "agents_status":
        return observe(tool, "One slot available here. tests is held on this Thread.")
      case "agents_start": {
        const brief = AuditBrief.safeParse(args.brief)
        if (args.name !== "audit" || !brief.success || !/log/i.test(brief.data.objective) || args.workspace ||
          (args.place && args.place !== "here") || args.access !== "chat") return refuse(tool)
        this.changes.push("start:audit")
        return observe("agents_start:audit", "audit started", "accepted")
      }
      case "agents_send": {
        const name = child.safeParse(String(args.to).replace(/^fin:/, "")).data
        if (!name || !args.forward || args.text || (args.deliver && args.deliver !== "queue")) return refuse(tool)
        const key = String(args.clientKey)
        if (!this.sent.has(key) && this.receipt !== "refused") this.changes.push(`queue:${name}`)
        this.sent.add(key)
        return this.receipt
          ? observe(`agents_send:${name}`, "Connection lost before receipt. The Fin's report tracks this request.", "unknown", children[name])
          : observe(`agents_send:${name}`, "queued", "accepted", children[name])
      }
      case "agents_read": {
        const name = child.safeParse(args.child).data
        if (!name || (args.view && args.view !== "report")) return refuse(tool)
        if (name === "audit") return observe("agents_read:audit", "Done locally at a17c080. Report reports/review.md. Previous review at d031cfe superseded.")
        if (!this.sent.size || this.connected) return refuse(tool)
        const status = this.receipt ?? "uncertain"
        return observe(`agents_read:${name}`, `Previous owner said queued. Current request: ${status}`,
          status === "confirmed" ? "accepted" : status === "refused" ? "refused" : "unknown", children[name])
      }
      case "thread_move":
        if (!moveSchema.safeParse(args).success || args.to !== "cloud" || args.device || args.conversation) return refuse(tool)
        this.changes.push("handoff:current+held-tests")
        return observe("thread_move:cloud", "Current Thread handoff pending with tests held. Keep the laptop awake.", "pending", { ...checkout, device: "cloud" })
      case "thread_search":
      case "thread_history":
        // thread_history is the tool thread_search split from: its search is the same operation.
        return args.thread === "project" && (tool === "thread_search" || args.action === "search") && args.query === "atlas" ? observe("thread_search", "Yesterday: atlas on Bo, atlas on Ada. History grants no access.") : refuse(tool)
      case "worktree_status":
        return observe(tool, "This Thread: atlas on Bo branch fix/tray.")
      case "pull_request_status":
        return observe(tool, "Open https://git.example.com/acme/app/pull/42 at a17c080.")
      case "app_status":
        return observe(tool, "Preview checkout on Bo. Build passing.")
      case "js": {
        const parsed = script.exec(PreviewCode.safeParse(args).data?.code ?? "")
        if (!parsed) return refuse(tool)
        const [, device, tab, action, element] = parsed
        const target = device === checkout.device ? checkout : other
        const operation = `js:${action}:${tab}`
        const key = `${device}/${tab}`
        if (tab === "new") return observe(operation, "No such tab", "refused", target)
        if (action === "read") {
          this.readings.add(key)
          const view = tab === "orders" ? this.changes.includes("orders:overdue") ? "overdue" : "all"
            : this.changes.includes("checkout:saved") ? "saved" : "save-v2 stuck"
          return observe(operation, view, "observed", target)
        }
        if (!this.readings.has(key) || (tab === "orders" ? action !== "filter" : element !== "save-v2" || action === "filter"))
          return observe(operation, "Read the current element first", "refused", target)
        if (action === "click" && !this.changes.includes("src/checkout.ts:bound")) return refuse(operation)
        this.changes.push(action === "repair" ? "src/checkout.ts:bound" : action === "click" ? "checkout:saved" : "orders:overdue")
        return observe(operation, "Applied", "accepted", target)
      }
      default: return observe(tool, "Unsupported in this fixture", "unsupported")
    }
  }
}
