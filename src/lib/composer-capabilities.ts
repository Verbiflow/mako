import {
  MAKO_COMPUTER_SERVER,
  MAKO_THREAD_SERVER,
  onMakoList,
  reachableMcpServers,
} from "@mako/host/contracts/mcp-reach"
import {
  UNIVERSAL_SKILL_PROVIDER,
  skillDelivery,
} from "@mako/host/contracts/skill-reach"
import { mentionMatcher } from "./fuzzy"
import type {
  McpRegistrySnapshot,
  McpServerRecord,
  McpTransport,
  SkillDelivery,
  SkillRecord,
  SkillRegistrySnapshot,
} from "./types"

/**
 * What the composer offers behind `/` and `$`: the skills and MCP servers the
 * selected provider will have when it answers. Every installed skill is
 * offered, because a reference to one the provider lacks is handed over in
 * the message (`skill-reach.ts`); the row says where the copy comes from so
 * the pick is informed. Servers come from the same reach predicate the host
 * projects into a launch. Installing a skill for a provider, so it loads it
 * itself, lives in Settings.
 */

export type CapabilityKind = "skill" | "mcp"

export interface CapabilityItem {
  kind: CapabilityKind
  name: string
  description: string
  /** Mako gives it to every harness (a server on Mako's own list); it wears the fin instead of a generic glyph. */
  builtIn: boolean
  /** Short provenance, shown only when it says something the name does not. */
  badge?: string
  /**
   * Where what the provider receives comes from, when not its own: for a
   * skill the handover's source (another provider, or `agents` for the
   * universal root), for a server the provider whose portable configuration
   * reaches this launch.
   */
  from?: string
  /** Set when the provider cannot use it as-is; the row is still listed, but dim. */
  blocked?: string
  /** A skill's route to the provider; the chip in the draft reads the same. */
  delivery?: SkillDelivery
}

export interface CapabilityMatch {
  item: CapabilityItem
  /** Positions in `item.name` the query matched, for highlighting. */
  indices: number[]
}

export interface CapabilityGroup {
  kind: CapabilityKind
  label: string
  matches: CapabilityMatch[]
  /** How many the provider has in all; larger than `matches` when the browse list is capped. */
  total: number
}

export interface CapabilityCatalog {
  search: (query: string) => CapabilityGroup[]
  /** Skills another provider owns that this one would be handed; a hint towards installing them. */
  foreign: number
}

export interface SkillReach {
  items: CapabilityItem[]
  /** Skills another provider owns that this one would be handed. */
  foreign: number
}

/** Product copy for Mako's own servers; the registry's detail is operational. */
const BUILT_IN_DESCRIPTIONS = new Map<string, string>([
  [MAKO_COMPUTER_SERVER, "Drive pages, native windows, and system tasks"],
  [MAKO_THREAD_SERVER, "This Thread's worktree, app and recipe"],
])

export function isMakoServerName(name: string): boolean {
  return BUILT_IN_DESCRIPTIONS.has(name)
}

/**
 * Only what the name cannot carry. `manual` is the skill's own word
 * (`disable-model-invocation`): the model never picks it up on its own, so
 * typing it is the one way in. `project` is a copy that lives in this
 * checkout.
 */
function skillBadge(
  skill: SkillRecord,
  delivery: SkillDelivery
): string | undefined {
  if (skill.manual) return "manual"
  if (delivery.kind === "missing") return undefined
  return skill.origins.some(
    (origin) =>
      origin.scope === "workspace" && origin.provenance === delivery.path
  )
    ? "project"
    : undefined
}

export function skillItems(
  snapshot: SkillRegistrySnapshot | null,
  harness: string
): SkillReach {
  if (!snapshot) return { items: [], foreign: 0 }
  const items: CapabilityItem[] = []
  let foreign = 0
  for (const skill of snapshot.skills) {
    const delivery = skillDelivery(skill, harness, snapshot.providers)
    if (delivery.kind === "missing") continue
    const item: CapabilityItem = {
      kind: "skill",
      name: skill.name,
      description: skill.description,
      builtIn: false,
      delivery,
    }
    const badge = skillBadge(skill, delivery)
    if (badge) item.badge = badge
    if (delivery.kind === "handover") {
      item.from = delivery.from
      if (delivery.from !== UNIVERSAL_SKILL_PROVIDER) foreign += 1
    }
    if (skill.blockReason) item.blocked = skill.blockReason
    items.push(item)
  }
  // The provider's own skills lead; what it would be handed follows. Within
  // each, the registry's alphabetical order holds.
  items.sort(
    (left, right) =>
      Number(right.delivery?.kind === "native") -
      Number(left.delivery?.kind === "native")
  )
  return { items, foreign }
}

function serverDescription(server: McpServerRecord): string {
  const builtIn = BUILT_IN_DESCRIPTIONS.get(server.name)
  if (builtIn) return builtIn
  if (server.detail) return server.detail
  if (server.transport === "stdio")
    return [server.command, ...(server.args ?? [])].filter(Boolean).join(" ")
  if (server.url) {
    try {
      return new URL(server.url).host
    } catch {
      return server.url
    }
  }
  return server.transport
}

function serverBadge(
  server: McpServerRecord,
  harness: string
): string | undefined {
  const own = server.origins.filter((origin) => origin.provider === harness)
  if (own.some((origin) => origin.scope === "workspace")) return "project"
  return undefined
}

/** The provider whose portable definition reaches this harness, when it is not the harness's own. */
function serverSource(
  server: McpServerRecord,
  harness: string
): string | undefined {
  if (onMakoList(server)) return undefined
  if (server.origins.some((origin) => origin.provider === harness)) return undefined
  return server.origins[0]?.provider
}

export function mcpItems(
  snapshot: McpRegistrySnapshot | null,
  harness: string,
  transports: readonly McpTransport[]
): CapabilityItem[] {
  const items: CapabilityItem[] = []
  if (snapshot) {
    for (const server of reachableMcpServers(snapshot, harness, transports)) {
      const item: CapabilityItem = {
        kind: "mcp",
        name: server.name,
        description: serverDescription(server),
        builtIn: onMakoList(server),
      }
      const badge = serverBadge(server, harness)
      if (badge) item.badge = badge
      const from = serverSource(server, harness)
      if (from) item.from = from
      if (server.blockReason) item.blocked = server.blockReason
      items.push(item)
    }
  }
  // Mako's own servers lead: every harness has them.
  return items.sort(
    (left, right) =>
      Number(right.builtIn) - Number(left.builtIn) ||
      left.name.localeCompare(right.name)
  )
}

/** Browsing shows both groups at a glance; typing narrows within all of them. */
const LIMITS = { browse: { skill: 6, mcp: 6 }, search: { skill: 8, mcp: 6 } }

interface ScoredMatch extends CapabilityMatch {
  score: number
}

function rank(
  items: CapabilityItem[],
  query: string,
  limit: number
): ScoredMatch[] {
  if (!query.trim()) return items.slice(0, limit).map((item) => ({ item, indices: [], score: 0 }))
  const top: ScoredMatch[] = []
  const match = mentionMatcher(query)
  for (const item of items) {
    const onName = match(item.name)
    // A description hit keeps the row reachable but never outranks a name hit.
    const onText = onName ? null : match(item.description)
    if (!onName && !onText) continue
    const score = onName ? onName.score + 500 : (onText?.score ?? 0)
    const entry = { item, indices: onName?.indices ?? [], score }
    const at = top.findIndex((candidate) => score > candidate.score)
    if (at === -1) top.push(entry)
    else top.splice(at, 0, entry)
    if (top.length > limit) top.pop()
  }
  return top
}

/** `mcp:` narrows to servers, so the typed token and the filter agree. */
const MCP_QUERY = /^mcp:/i

export function capabilityCatalog(
  skills: SkillRegistrySnapshot | null,
  servers: McpRegistrySnapshot | null,
  harness: string,
  transports: readonly McpTransport[],
): CapabilityCatalog {
  const found = skillItems(skills, harness)
  const reachable = mcpItems(servers, harness, transports)
  return { foreign: found.foreign, search: (query) => groupsFor(found.items, reachable, query) }
}

function groupsFor(skills: CapabilityItem[], reachable: CapabilityItem[], query: string): CapabilityGroup[] {
  const typed = query.trim()
  const serversOnly = MCP_QUERY.test(typed)
  const term = serversOnly ? query.trimStart().replace(MCP_QUERY, "") : query
  const limits = typed ? LIMITS.search : LIMITS.browse
  const ranked = [
    { kind: "skill" as const, label: "Skills", matches: serversOnly ? [] : rank(skills, term, limits.skill), total: skills.length },
    { kind: "mcp" as const, label: "MCP servers", matches: rank(reachable, term, limits.mcp), total: reachable.length },
  ].filter((group) => group.matches.length > 0)
  // While typing, the group holding the best hit leads; a name hit on a
  // server should not sit under skills that only matched in a description.
  if (term) ranked.sort((left, right) => (right.matches[0]?.score ?? 0) - (left.matches[0]?.score ?? 0))
  return ranked.map((group) => ({
    ...group,
    matches: group.matches.map(({ item, indices }) => ({ item, indices })),
  }))
}
