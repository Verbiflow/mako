/**
 * A project's icon. The person's own choice wins (Settings › Projects & Git, `rail.projectIcons`, which follows the account);
 * then the repository's own picture (a logo or icon file in it, read by the host); then its GitHub owner's avatar, when
 * no other project here shares that owner; then one of Mako's generated icons, picked by a hash of the project's name,
 * so the same repository wears the same icon on every device whatever folder it was cloned into.
 *
 * Each generated icon is a square tile in its own hue with an abstract mark in the hue deepened, drawn from a few
 * paths on a 16-unit grid: `ink` layers at full strength, `soft` ones at half, `line` ones stroked. Mako's corners are
 * square, so the tile is too, and a square in the rail is always a project.
 */
export interface GeneratedIcon {
  id: GeneratedIconId
  /** The tile's oklch hue. */
  hue: number
  layers: readonly IconLayer[]
}

export type IconLayer = readonly [tone: "ink" | "soft" | "line" | "soft-line", d: string]

export const GENERATED_ICON_IDS = [
  "arc", "split", "orbit", "bars", "kite", "grid", "wave", "rise",
  "steps", "cross", "moon", "stripes", "frame", "arch", "dots", "chevrons",
] as const
export type GeneratedIconId = (typeof GENERATED_ICON_IDS)[number]

const ICONS = {
  arc: { hue: 250, layers: [["soft", "M3 3h10v10H3z"], ["ink", "M3 13V3a10 10 0 0 1 10 10z"]] },
  split: { hue: 28, layers: [["ink", "M3 3h10L3 13z"], ["soft", "M13 3v10H3z"]] },
  orbit: { hue: 155, layers: [["ink", "M8 3a5 5 0 1 1 0 10A5 5 0 0 1 8 3zm0 2.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6z"], ["soft", "M8 6.6a1.4 1.4 0 1 1 0 2.8 1.4 1.4 0 0 1 0-2.8z"]] },
  bars: { hue: 62, layers: [["ink", "M3 3.5h10v2.2H3z"], ["ink", "M3 6.9h7v2.2H3z"], ["soft", "M3 10.3h4v2.2H3z"]] },
  kite: { hue: 318, layers: [["soft", "M8 2.5 13.5 8h-11z"], ["ink", "M2.5 8h11L8 13.5z"]] },
  grid: { hue: 200, layers: [["ink", "M3 3h4.4v4.4H3z"], ["soft", "M8.6 3H13v4.4H8.6z"], ["soft", "M3 8.6h4.4V13H3z"], ["ink", "M8.6 8.6H13V13H8.6z"]] },
  wave: { hue: 228, layers: [["line", "M2.5 6.2c1.4-1.7 2.7-1.7 3.8 0s2.4 1.7 3.6 0 2.4-1.7 3.6 0"], ["soft-line", "M2.5 10.2c1.4-1.7 2.7-1.7 3.8 0s2.4 1.7 3.6 0 2.4-1.7 3.6 0"]] },
  rise: { hue: 78, layers: [["ink", "M3.2 11a4.8 4.8 0 0 1 9.6 0z"], ["soft", "M2.5 12.3h11v1.4h-11z"]] },
  steps: { hue: 282, layers: [["ink", "M3 13v-3h3.3V7h3.4V4H13v9z"], ["soft", "M3 8.6h1.9v1.4H3zM6.3 5.6h1.9V7H6.3z"]] },
  cross: { hue: 8, layers: [["soft", "M3 3h10v10H3z"], ["ink", "M6.6 3h2.8v3.6H13v2.8H9.4V13H6.6V9.4H3V6.6h3.6z"]] },
  moon: { hue: 108, layers: [["ink", "M8 3a5 5 0 0 0 0 10z"], ["soft", "M8 3a5 5 0 0 1 0 10z"]] },
  stripes: { hue: 348, layers: [["line", "M3 9.5 9.5 3M3 13 13 3"], ["soft-line", "M6.5 13 13 6.5"]] },
  frame: { hue: 172, layers: [["ink", "M3 3h10v10H3zm1.8 1.8v6.4h6.4V4.8z"], ["soft", "M6.6 6.6h2.8v2.8H6.6z"]] },
  arch: { hue: 300, layers: [["ink", "M3 13V8a5 5 0 0 1 10 0v5h-2.6V8a2.4 2.4 0 0 0-4.8 0v5z"]] },
  dots: { hue: 42, layers: [["soft", "M4.6 9.9a1.7 1.7 0 1 1 0 3.4 1.7 1.7 0 0 1 0-3.4zM11.4 2.7a1.7 1.7 0 1 1 0 3.4 1.7 1.7 0 0 1 0-3.4z"], ["ink", "M8 6.2a1.8 1.8 0 1 1 0 3.6 1.8 1.8 0 0 1 0-3.6z"]] },
  chevrons: { hue: 266, layers: [["line", "M3.8 4.5 7.3 8l-3.5 3.5"], ["soft-line", "M8.7 4.5 12.2 8l-3.5 3.5"]] },
} satisfies Record<GeneratedIconId, Omit<GeneratedIcon, "id">>

export const GENERATED_ICONS: readonly GeneratedIcon[] = GENERATED_ICON_IDS.map((id) => ({ id, ...ICONS[id] }))

const ICON_IDS: ReadonlySet<string> = new Set(GENERATED_ICON_IDS)

/** Whether a stored choice names an icon this build draws: one from a newer Mako, or none, reads as no choice. */
export function isGeneratedIconId(value: string | undefined): value is GeneratedIconId {
  return value !== undefined && ICON_IDS.has(value)
}

/**
 * What a project is known by across devices: its folder's last name, lower-cased, a trailing `.git` dropped. Two Macs
 * that cloned `acme/api` into different places both say `api`; its full path would differ on each.
 */
export function projectIdentity(nameOrFolder: string): string {
  const last = nameOrFolder.replace(/[\\/]+$/, "").split(/[\\/]/).at(-1) ?? ""
  return last.replace(/\.git$/i, "").trim().toLowerCase()
}

/** FNV-1a over the identity's UTF-16 units: small, fast and the same in every JavaScript engine. */
export function identityHash(identity: string): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < identity.length; index += 1) {
    hash ^= identity.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash >>> 0
}

/** The generated icon a project wears by default: the same for the same identity everywhere. */
export function generatedIconFor(identity: string): GeneratedIcon {
  return GENERATED_ICONS[identityHash(identity) % GENERATED_ICONS.length]!
}

export function generatedIcon(id: GeneratedIconId): GeneratedIcon {
  return { id, ...ICONS[id] }
}

/** Where a project's picture came from, for its tip and Settings. */
export type ProjectImageSource = "repository" | "github"

export type ProjectIcon =
  | { kind: "image"; src: string; source: ProjectImageSource }
  | { kind: "generated"; icon: GeneratedIcon; chosen: boolean }

export interface ProjectIconFacts {
  /** `projectIdentity` of the project. */
  identity: string
  /** The person's choice for it (`rail.projectIcons`), when they made one this build reads. */
  chosen?: string | undefined
  /** A logo or icon file in the repository, as a data URL. */
  repositoryImage?: string | null | undefined
  /** Its GitHub owner's avatar, as a data URL. */
  ownerImage?: string | null | undefined
  /** Another project here has the same owner avatar: one picture on several projects tells none of them apart. */
  ownerShared?: boolean
}

/** The icon a project wears, by the order this module's comment gives. */
export function chooseProjectIcon(facts: ProjectIconFacts): ProjectIcon {
  if (isGeneratedIconId(facts.chosen)) return { kind: "generated", icon: generatedIcon(facts.chosen), chosen: true }
  if (facts.repositoryImage) return { kind: "image", src: facts.repositoryImage, source: "repository" }
  if (facts.ownerImage && !facts.ownerShared) return { kind: "image", src: facts.ownerImage, source: "github" }
  return { kind: "generated", icon: generatedIconFor(facts.identity), chosen: false }
}

/** The person's icon choices as `rail.projectIcons` keeps them: an icon's id by `projectIdentity`. */
export interface ProjectIconChoices {
  readonly [identity: string]: string
}

/** `rail.projectIcons` with `identity` set to `id`, or back to automatic with null. */
export function withProjectIcon(map: ProjectIconChoices, identity: string, id: GeneratedIconId | null): ProjectIconChoices {
  return id === null ? Object.fromEntries(Object.entries(map).filter(([key]) => key !== identity)) : { ...map, [identity]: id }
}
