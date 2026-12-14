import { z } from "zod"
import { McpServerNameSchema } from "./config-kinds.js"

// A device supplies data, never connection settings. A string must also match the value the owner reviewed.
export const McpField = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/)
  .refine((name) => !/(auth|token|secret|cookie|passw|credential|header|url|uri|endpoint|command|cmd|key|constructor|prototype)/i.test(name))
export const McpChoice = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/)
export const DeviceTool = { server: McpServerNameSchema, tool: z.string().regex(/^[a-zA-Z0-9_.-]{1,128}$/) }
export const DeviceMcpCommand = z.lazy(() => z.object({
  action: z.literal("mcp-call"),
  ...DeviceTool,
  args: z.record(McpField, z.union([z.int(), z.boolean(), McpChoice])).refine((args) => Object.keys(args).length <= 12),
  reason: z.string().trim().min(3).max(300).regex(/^[^\p{Cc}\p{Cf}]+$/u).refine((text) => !/(:\/\/|bearer |authorization:|cookie:)/i.test(text)),
}).strict())
export const DeviceMcpAnswer = z.string().max(32_768).refine((text) => new TextEncoder().encode(text).byteLength <= 32_768)
export type DeviceMcpCall = z.infer<typeof DeviceMcpCommand>

export type DeviceLogin = { url: string; issuer: string; login: string }
export interface DeviceMcp {
  connection(server: string): Promise<DeviceLogin | undefined>
  run(call: DeviceMcpCall, connection: DeviceLogin, signal: AbortSignal, check: (effect?: boolean) => Promise<void>): Promise<string>
}

export const DeviceMcpActSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("list") }).strict(),
  z.object({ kind: z.literal("share"), id: z.uuid(), variable: z.array(McpField).max(12) }).strict(),
  z.object({ kind: z.literal("remove"), id: z.uuid() }).strict(),
]))
export type DeviceMcpAct = z.infer<typeof DeviceMcpActSchema>
export type DeviceMcpRow = {
  id: string
  shared: boolean
  unavailable?: boolean
  source: string
  thread: string
  label: string
  host: string
  server: string
  tool: string
  fields: { name: string; value: string | number | boolean; type: "integer" | "boolean" | "string" }[]
  variable: string[]
}
