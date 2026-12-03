import { MAKO_SERVER_INSTRUCTIONS, primerText } from "@mako/host/contracts/primer"
import { ruleParts, type PersonLayers, type RulePart } from "@mako/host/contracts/apexes"
import type { McpRegistrySnapshot, McpTransport, SkillRegistrySnapshot } from "@/lib/types"
import { mcpItems, skillItems } from "@/lib/composer-capabilities"

/** One thing a new message's agent loads, with what it costs where Mako knows it. */
export interface LoadItem {
  name: string
  /** How it reaches the agent, in a few words. */
  how: string
  /** The characters it adds to the agent's context; undefined where Mako can't know before the launch (a server's tools). */
  chars?: number
}

export interface LoadGroup {
  title: string
  items: LoadItem[]
}

export interface AgentLoadInput {
  harness: string
  transports: readonly McpTransport[]
  skills: SkillRegistrySnapshot | null
  servers: McpRegistrySnapshot | null
  /** The person's layers for the folder, as the host reads them (`mako:rule-layers`); undefined until it answers. */
  layers: PersonLayers | undefined
  folderName: string
}

/**
 * What the composer's harness loads with the next message, from the same rules a launch reads: Mako's primer and its
 * server's instructions (`primerText`, `MAKO_SERVER_INSTRUCTIONS`), the person's rule layers as the note carries them
 * (`ruleParts`, cut to its budget), the skills it reaches (`skillDelivery`: loaded by the harness, or handed over when used),
 * and the MCP servers it reaches (`reachableMcpServers`). Pure: it reads the snapshots the composer already holds.
 */
export function agentLoad(input: AgentLoadInput): LoadGroup[] {
  const groups: LoadGroup[] = [{
    title: "Mako",
    items: [
      { name: "Primer", how: "Mako's ways of working", chars: primerText({ role: "thread", noRecipe: false, computer: true }).length },
      { name: "Mako's tools", how: "their instructions", chars: MAKO_SERVER_INSTRUCTIONS.length },
    ],
  }]
  if (input.layers) {
    const parts = ruleParts({ ...input.layers, folderName: input.folderName, as: "thread" }).filter((part) => part.chars > 0)
    if (parts.length) groups.push({ title: "Rules", items: parts.map(ruleItem) })
  }
  const skills = skillItems(input.skills, input.harness).items
  if (skills.length)
    groups.push({
      title: "Skills",
      // A skill the harness loads itself costs its name and description until the agent reads it; one it doesn't
      // load costs nothing until the person uses it, when its instructions ride the message (`skillDelivery`).
      items: skills.map((skill) => skill.delivery?.kind === "native"
        ? { name: skill.name, how: "loads it itself", chars: skill.name.length + skill.description.length + 2 }
        : { name: skill.name, how: "handed over when you use it" }),
    })
  const servers = mcpItems(input.servers, input.harness, input.transports)
  if (servers.length)
    groups.push({ title: "MCP servers", items: servers.map((server) => ({ name: server.name, how: server.builtIn ? "on Mako's list" : server.from ? `from ${server.from}` : "its own" })) })
  return groups
}

function ruleItem(part: RulePart): LoadItem {
  const how = part.fit === "left-out" ? "left out to fit" : part.fit === "cut" ? `cut to fit, of ${part.chars.toLocaleString()}` : part.audience
  return { name: part.label, how, chars: part.sent }
}

/** Every item's known characters together. */
export function loadChars(groups: readonly LoadGroup[]): number {
  return groups.reduce((sum, group) => sum + group.items.reduce((inner, item) => inner + (item.chars ?? 0), 0), 0)
}
