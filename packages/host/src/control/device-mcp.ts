import { randomUUID } from "node:crypto"
import { z } from "zod"
import { callDigest } from "@mako/protocol/device-trust"
import { DeviceMcpCommand, McpField, type DeviceMcpAct, type DeviceMcpCall, type DeviceMcpRow } from "../contracts/device-mcp.js"
import type { CloudTool } from "./device-trust.js"
import type { RemoteHostParts } from "./remote-control.js"

const Rule = z.lazy(() => z.object({
  connection: z.string(), source: z.string(), thread: z.string(), label: z.string(), host: z.string(), call: DeviceMcpCommand, variable: z.array(McpField),
}))
type Rule = z.infer<typeof Rule>
type Sender = { owner: string; cloud: CloudTool; thread: string } | { owner: string; device: string; key: string; thread: string; apex?: string }
type Candidate = { owner: string; scope: string; sender: Sender; rule: Rule; expires: number }

const Flag = z.boolean()
function fieldType(value: DeviceMcpCall["args"][string]): DeviceMcpRow["fields"][number]["type"] {
  if (Number.isSafeInteger(value)) return "integer"
  return Flag.safeParse(value).success ? "boolean" : "string"
}

function row(id: string, { source, thread, label, host, call, variable }: Rule, shared: boolean): DeviceMcpRow {
  const fields = Object.entries(call.args).map(([name, value]) => ({ name, value, type: fieldType(value) }))
  return { id, source, thread, label, host, server: call.server, tool: call.tool, fields, variable, shared }
}

function accepts(rule: Rule, { args }: DeviceMcpCall): boolean {
  const expected = Object.entries(rule.call.args)
  return expected.length === Object.keys(args).length && expected.every(([key, value]) =>
    rule.variable.includes(key) ? fieldType(args[key]) === fieldType(value) : args[key] === value)
}

/** A signed attempt can leave a short-lived suggestion. Only the local settings window can turn it into a share. */
export class DeviceMcpShares {
  readonly #parts: RemoteHostParts
  readonly #pending = new Map<string, Candidate>()

  constructor(parts: RemoteHostParts) {
    this.#parts = parts
  }

  async #owner() {
    const facts = await this.#parts.trust?.operationIdentity?.()
    if (facts) return callDigest([facts.env, facts.account, facts.device])
  }

  async #context(sender: Sender, call: DeviceMcpCall) {
    const { access, mcp, trust } = this.#parts
    if (!mcp || !access || !(await access.setting()).elsewhere || await access.protection() !== "enforce") return
    const owner = await this.#owner()
    const source = "cloud" in sender
      ? trust?.cloudToolAllowed?.(sender.cloud) && `Cloud · ${sender.cloud.runtime}`
      : trust?.deviceToolCaller?.(sender.device, sender.key, sender.thread, sender.apex)
    if (owner !== sender.owner || !source) return
    const connection = await mcp.connection(call.server)
    if (!connection) return
    const scope = await callDigest([owner, sender, call.server, call.tool, connection])
    return { owner, source, connection, scope }
  }

  async settings(act: DeviceMcpAct): Promise<DeviceMcpRow[]> {
    const db = this.#parts.operations
    const owner = await this.#owner()
    if (!owner || !db || !this.#parts.mcp) return []
    for (const [id, entry] of this.#pending) if (entry.expires <= Date.now()) this.#pending.delete(id)
    if (act.kind === "remove") {
      if (this.#pending.get(act.id)?.owner === owner) this.#pending.delete(act.id)
      db.withdraw(owner, act.id)
    }
    if (act.kind === "share") {
      const item = this.#pending.get(act.id)
      if (!item || item.owner !== owner || (await this.#context(item.sender, item.rule.call))?.scope !== item.scope
        || act.variable.some((key) => !Object.hasOwn(item.rule.call.args, key) || fieldType(item.rule.call.args[key]) === "string")
        || item.expires <= Date.now() || !this.#pending.delete(act.id)) throw new Error("Refresh to review the current request.")
      await db.share(owner, item.scope, act.id, JSON.stringify({ ...item.rule, variable: act.variable }))
    }
    const entries = (await db.shares(owner)).map(({ id, value }) => ({ id, rule: Rule.parse(JSON.parse(value)), shared: true }))
    for (const [id, item] of this.#pending) if (item.owner === owner) entries.push({ id, rule: item.rule, shared: false })
    const connections = new Map<string, string>()
    for (const server of new Set(entries.map(({ rule }) => rule.call.server))) {
      const connection = await this.#parts.mcp.connection(server).catch(() => undefined)
      if (connection) connections.set(server, await callDigest(connection))
    }
    if (await this.#owner() !== owner) return []
    return entries.map(({ id, rule, shared }) => ({
      ...row(id, rule, shared), unavailable: connections.get(rule.call.server) !== rule.connection,
    }))
  }

  async resolve(sender: Sender, label: string, call: DeviceMcpCall, expires: number, receipt: boolean, signal: AbortSignal, attempt?: string) {
    const { operations, mcp } = this.#parts
    const context = await this.#context(sender, call)
    if (!context || !operations || !mcp || expires <= Date.now()) return
    const { scope, owner, connection, source } = context
    const [saved] = await operations.shares(owner, scope)
    if (!saved) {
      if (receipt) return
      const fingerprint = await callDigest(connection)
      // Insert without yielding between the capacity check and the write, even for a burst of signed calls.
      if (![...this.#pending.values()].some((item) => item.scope === scope && item.expires > Date.now())) {
        if (this.#pending.size >= 32) this.#pending.delete(this.#pending.keys().next().value ?? "")
        const rule = { connection: fingerprint, call, variable: [], source, thread: sender.thread, label, host: new URL(connection.url).host }
        this.#pending.set(randomUUID(), { scope, owner, sender, rule, expires: Math.min(expires, Date.now() + 600_000) })
      }
      return
    }
    if (!accepts(Rule.parse(JSON.parse(saved.value)), call)) return
    return {
      owner, identity: saved.id,
      receipt: (id: string) => callDigest([id, saved.id, call]),
      check: async (effect = false) => {
        if (effect && "cloud" in sender && (!attempt || !await this.#parts.trust?.cloudToolCurrent?.(sender.cloud, attempt)))
          throw new Error("The cloud Thread or its device access changed. Check the outcome before proceeding.")
        if ((await this.#context(sender, call))?.scope !== scope || expires <= Date.now() || !operations.hasShare(saved.id))
          throw new Error("The MCP share or device context changed. Check the outcome before proceeding.")
      },
      run: (check: (effect?: boolean) => Promise<void>) => mcp.run(call, connection, signal, check),
    }
  }
}
