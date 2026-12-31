import type {
  SkillDelivery,
  SkillOrigin,
  SkillProviderStatus,
  SkillRecord,
} from "./mcp-skills-integrations.js"
import type { InstructionBlock } from "./mako-layer.js"

/**
 * Which copy of a skill a provider gets when a message references it.
 *
 * A skill discovered under a provider's own roots is that provider's to load;
 * Mako points at it and stays out of the way. A skill found only under
 * another provider's roots, or under `.agents/skills` for a provider not
 * verified to read that root, is handed over: its instructions ride in the
 * prompt and its directory is named for the supporting files. So is a
 * project skill in a folder whose provider won't load the project's skills
 * (Grok's untrusted folder). The composer's
 * chip, the menu's badge and the send all read this one rule, so what the
 * user sees before sending is what the provider receives.
 */
export const UNIVERSAL_SKILL_PROVIDER = "agents"

/** The largest SKILL.md body carried inside a prompt; above it the prompt points at the file. */
export const SKILL_HANDOVER_LIMIT = 24 * 1024

export type SkillReader = Pick<SkillProviderStatus, "id" | "readsUniversalRoot" | "readsUniversalWorkspace" | "readsThreadSkills" | "readsWorkspace">
type SkillPlace = Pick<SkillOrigin, "provider" | "scope">

function isNative(
  origin: SkillPlace,
  harness: string,
  provider: SkillReader | undefined
): boolean {
  if (origin.scope === "workspace" && provider?.readsWorkspace === false) return false
  const readsUniversal = origin.scope === "workspace" ? (provider?.readsUniversalWorkspace ?? provider?.readsUniversalRoot) : provider?.readsUniversalRoot
  return origin.provider === harness || (readsUniversal === true && origin.provider === UNIVERSAL_SKILL_PROVIDER)
}

/**
 * The copy a delivery names. A project copy is the most specific and is the
 * one a CLI loads over its user copy, so it wins; for a handover the
 * universal root is neutral, so it beats another provider's; the registry's
 * order settles the rest.
 */
function preferred(origins: readonly SkillOrigin[]): SkillOrigin | undefined {
  return (
    origins.find((origin) => origin.scope === "workspace") ??
    origins.find((origin) => origin.provider === UNIVERSAL_SKILL_PROVIDER) ??
    origins[0]
  )
}

/** The origin a delivery reads from: the provider's own copy when it has one, else the handover's. */
export function skillDeliveryOrigin(
  skill: SkillRecord,
  harness: string,
  providers: readonly SkillProviderStatus[]
): { origin: SkillOrigin; native: boolean } | undefined {
  const provider = providers.find((candidate) => candidate.id === harness)
  const own = skill.origins.filter((origin) =>
    isNative(origin, harness, provider)
  )
  const native = preferred(own)
  if (native) return { origin: native, native: true }
  const origin = preferred(skill.origins)
  return origin ? { origin, native: false } : undefined
}

/** Where a handover came from, as prose: a provider's name from the snapshot, or the universal root. */
function skillSourceProse(
  from: string,
  providers: readonly SkillProviderStatus[]
): string {
  if (from === UNIVERSAL_SKILL_PROVIDER)
    return "the universal skills folder (.agents/skills)"
  return `${providers.find((provider) => provider.id === from)?.label ?? from}'s skills`
}

export function skillDelivery(
  skill: SkillRecord,
  harness: string,
  providers: readonly SkillProviderStatus[]
): SkillDelivery {
  const chosen = skillDeliveryOrigin(skill, harness, providers)
  if (!chosen) return { kind: "missing" }
  if (chosen.native) return { kind: "native", path: chosen.origin.provenance }
  return {
    kind: "handover",
    path: chosen.origin.provenance,
    from: chosen.origin.provider,
    source: skillSourceProse(chosen.origin.provider, providers),
  }
}

/** Resolve a typed name against the registry; an unknown name is `missing`. */
export function skillDeliveryFor(
  skills: readonly SkillRecord[],
  providers: readonly SkillProviderStatus[],
  name: string,
  harness: string
): SkillDelivery {
  const skill = skills.find((entry) => entry.name === name)
  return skill ? skillDelivery(skill, harness, providers) : { kind: "missing" }
}

/** The most the `skills` block says; past it, how many more and where they're named. */
export const SKILLS_BLOCK_CHARS = 2_000

interface ListedSkill {
  name: string
  description: string
}

/** A note needs only a skill's description and the roots that make it native to a harness. */
export interface NoteSkill extends ListedSkill {
  origins: SkillPlace[]
}

/**
 * What of `snapshot` and the Thread's own skills (`thread`) `harness` doesn't load itself: the registry's skills it's
 * handed over (`skillDelivery`), and the Thread's, unless a launch of it loads them (`readsThreadSkills`). A Thread
 * skill takes the place of a registry skill of its name, as `skill read` reads it first.
 */
export function unloadedSkills(
  snapshot: { skills: readonly NoteSkill[]; providers: readonly SkillReader[] },
  thread: readonly ListedSkill[],
  harness: string
): ListedSkill[] {
  const provider = snapshot.providers.find((candidate) => candidate.id === harness)
  const own = provider?.readsThreadSkills ? [] : thread
  const named = new Set(thread.map((skill) => skill.name))
  return [
    ...own.map(({ name, description }) => ({ name, description })),
    ...snapshot.skills
      .filter((skill) => !named.has(skill.name) && skill.origins.length > 0 && !skill.origins.some(origin => isNative(origin, harness, provider)))
      .map(({ name, description }) => ({ name, description })),
  ]
}

/**
 * The `skills` block: each skill a harness doesn't load itself, `name: description`, and how to read one, within
 * `SKILLS_BLOCK_CHARS`, past which it says how many more and that `skill list` names them. Nothing when the harness
 * loads every skill itself.
 */
export function skillsBlock(listed: readonly ListedSkill[]): InstructionBlock | undefined {
  if (!listed.length) return undefined
  const lead = "Skills you can follow here that your harness doesn't load itself; skill read <name> gives one's instructions:"
  const lines: string[] = []
  let chars = lead.length
  for (const [index, skill] of listed.entries()) {
    const line = `- ${skill.name}: ${skill.description.replace(/\s+/g, " ").trim()}`
    const left = listed.length - index - 1
    const tail = left ? `\n…and ${left} more: skill list names them.` : ""
    if (chars + 1 + line.length + tail.length > SKILLS_BLOCK_CHARS) {
      lines.push(`…and ${listed.length - index} more: skill list names them.`)
      break
    }
    lines.push(line)
    chars += 1 + line.length
  }
  return { id: "skills", text: [lead, ...lines].join("\n") }
}
