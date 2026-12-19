import { PROJECT_THREADS, projectListFits, RAIL_DENSITIES, RAIL_GROUPINGS, RAIL_SCOPES, RAIL_SORTS } from "./rail-choices.js"
import type { Preferences, PreferencesAnswer } from "@mako/protocol/preferences"
import { z } from "zod"
import { CloudSpendCeilingSchema, FinCeilingSchema, FinDefaultsSchema, FinRuleSchema, FinTargetSchema, ROLE_RULES_CHARS, FIN_RULES_LIMIT, RunOutSchema, type RoleRules } from "./fin-tuning.js"
import type { JsonValue } from "./json.js"
import type { McpListServer } from "./mcp-skills-integrations.js"
import { SettingsPreferenceSchema } from "@mako/sessions/settings"
import { ModelOrderSchema } from "./model-order.js"
import { ApexPlacesSchema } from "./apex-places.js"
import { McpListServerSchema } from "./config-kinds.js"
import { OwnPricesSchema } from "./own-prices.js"
import { AppearanceSchema, SavedThemesSchema } from "./appearance.js"
import { PROJECT_FOLDER_RECORD_MEMBERS, PROJECT_FOLDER_RECORDS } from "./project-identity.js"

/** An authenticated answer, labeled before it leaves the enrollment that received it. */
export type AccountPreferences = PreferencesAnswer & { account: string }

/** The account's end of them (`GET`/`PATCH /v1/preferences`); undefined from a cloud that doesn't keep them yet. */
export interface PreferencesAccount {
  /** One instance per enrollment. A new enrollment of the same account can resume its edits. */
  readonly account: string
  readonly origin: string
  /** Files from before the origin was recorded belong only to the installed cloud. */
  readonly legacy?: boolean
  read(correlationId?: string): Promise<AccountPreferences | undefined>
  /**
   * Sends edits; answers every preference the account keeps after them, and those it refused by name (`rejected`).
   * `correlationId` names the request in this host's log and the account's.
   */
  write(preferences: Preferences, correlationId?: string): Promise<AccountPreferences | undefined>
}

/** An MCP server as it follows the account: its definition with the names of what it reads, never a value. */
const AccountMcpServerSchema = z.lazy(() => z.object({
  name: z.string().min(1).max(128),
  transport: z.enum(["stdio", "http", "sse"]),
  command: z.string().max(1024).optional(),
  args: z.array(z.string().max(1024)).max(64).optional(),
  url: z.string().max(2048).optional(),
  envNames: z.array(z.string().max(128)).max(64),
  headerNames: z.array(z.string().max(128)).max(64),
}))
export type AccountMcpServer = z.infer<typeof AccountMcpServerSchema>
/** How many texts of one project's committed recipe stay approved: a branch or two that differ from the main one. */
export const RECIPE_APPROVED_TEXTS = 4
/** How many projects' approvals the account keeps; the one approved longest ago gives way. */
export const RECIPE_APPROVED_PROJECTS = 60
const RecipeApprovedSchema = z.lazy(() => z.record(z.string().min(1).max(160), z.object({
  prints: z.array(z.string().regex(/^[0-9a-f]{32}$/)).min(1).max(RECIPE_APPROVED_TEXTS),
  at: z.number().int().nonnegative(),
})).refine((map) => Object.keys(map).length <= RECIPE_APPROVED_PROJECTS))
export type RecipeApproved = z.infer<typeof RecipeApprovedSchema>

const ProjectThreads = z.lazy(() => z.array(z.uuid()).min(2).max(PROJECT_THREADS))
const ProjectEvidence = z.string().max(37 * PROJECT_THREADS - 1).refine((value) => {
  const ids = value.split(".")
  return ProjectThreads.safeParse(ids).success && new Set(ids).size === ids.length
})
const ProjectList = z.lazy(() => z.array(ProjectEvidence).refine(projectListFits))

/** Mako's own MCP list as the account keeps it (`mcp.list`). */
export type AccountMcpList = Record<string, { server: McpListServer | null; at: number }>

/**
 * The preferences that follow the person's account (`@mako/protocol/preferences`), and the value each holds. The
 * account keeps them as JSON and never reads them; these schemas are what every surface reads them by. A value this
 * build can't read (a newer Mako's, say) is read as none, never as an error, and never written over unread.
 *
 * Each device keeps the rest for itself: its own number of Fins at once, the model it last used on each harness, its
 * editor, layout and the like. The keyboard's chords and each harness's model defaults follow the account (2026-11-29:
 * a second Mac shouldn't need setting up again).
 */
export const PREFERENCE_SCHEMAS = {
  /** The look on every surface: the system's, or one of Mako's two. */
  theme: z.enum(["system", "light", "dark"]),
  /**
   * The palette that mode wears (`contracts/appearance.ts`): a built-in one by name, or one the person or an agent
   * made, with its tokens; an agent's change says which Thread made it and what it replaced, for Undo. None: Mako's own.
   */
  appearance: AppearanceSchema,
  /** The palettes the person keeps by name, newest first, at most `SAVED_THEMES_MAX`. */
  "appearance.saved": SavedThemesSchema,
  /** Settings › Models, by harness: what Fins on each run on. */
  "fins.chosen": FinDefaultsSchema,
  /** The person's rules for which work goes where, in their order, and where the rest go. */
  "fins.rules": z.object({ rules: z.array(FinRuleSchema).max(FIN_RULES_LIMIT), otherwise: FinTargetSchema.optional() }),
  /** Standing rules for every Fin, every Thread that starts Fins, and every Apex, in the person's own words (`ROLE_RULES`). */
  "fins.forFins": z.string().trim().max(ROLE_RULES_CHARS),
  "fins.forLeads": z.string().trim().max(ROLE_RULES_CHARS),
  "fins.forApexes": z.string().trim().max(ROLE_RULES_CHARS),
  /** Fins at once across every place. */
  "fins.ceiling": FinCeilingSchema,
  /** A day's cloud spend, in cents: the ceiling the account holds its cloud machines to (`CLOUD_SPEND_DEFAULT_CENTS`). */
  "cloud.dailySpendCents": CloudSpendCeilingSchema,
  /** When a plan runs out mid-work: continue on the next tool, wait for the reset, or ask (`RunOut`). */
  "limits.onRunOut": RunOutSchema,
  /**
   * The switch builds before `limits.onRunOut` read: false for wait and ask, none for continue. Written beside it so an
   * older build on another Mac does the same; read with it (`runOutOf`), so that build's own switch still counts.
   */
  "fins.moveOnLimit": z.boolean(),
  /**
   * Settings › Usage: spend an account's reset credit by itself when a limit would hold work for hours
   * (`contracts/reset-credits.ts`). On unless the person turns it off.
   */
  "limits.autoReset": z.boolean(),
  /**
   * Agents may add the person's and a project's skills and servers without asking (`docs/agent-abilities.md`): off, each
   * is a proposal they approve; a run of removals is held for them either way.
   */
  "agents.addTools": z.boolean(),
  /** The same for servers on Mako's MCP list, the project's and the person's (Settings › Integrations › MCP servers). */
  "agents.addServers": z.boolean(),
  /** The same for the project's and the person's rule layers (Settings › Rules & skills). */
  "agents.editRules": z.boolean(),
  /** The same for a harness's hooks, the project's and the person's (Settings › Rules & skills). */
  "agents.editHooks": z.boolean(),
  /** The person's harness order, most preferred first: each harness at its first row in Settings › Models (`model-order.ts`). */
  harnessOrder: z.array(z.string().min(1).max(64)).max(32),
  /** Settings › Models' list with the rows the person pinned, in their order; none while nothing is pinned (`model-order.ts`). */
  "models.order": ModelOrderSchema,
  /** Older builds placed projects by path. Read until the first portable placement, never write it back. */
  "rail.projectOrder": z.array(z.string().min(1).max(4096)).max(400),
  /**
   * The icon the person chose for a project in Settings › Projects & Git, by its name as every device knows it
   * (`projectIdentity`): one of Mako's generated icons by id. A project not in it wears its own picture or the icon its
   * name picks (`project-icons.ts`); an id this build doesn't know reads as no choice.
   */
  "rail.projectIcons": z.record(z.string().min(1).max(128), z.string().min(1).max(32)).refine((map) => Object.keys(map).length <= 200),
  /**
   * The rail's Apexes as the person arranged them (`apex-places.ts`): their folders, each folder's Apexes and the top
   * level's placed by hand, by Thread, and the sort (Manual, Updated, Created). None: no folders, as last worked.
   */
  "rail.apexes": ApexPlacesSchema,
  // Independent edits on two devices should only replace the choice the person touched.
  "rail.pins": z.array(z.uuid()).max(400),
  // Projects travel only where independent Threads agree on the folder.
  "rail.projectPins": ProjectList,
  "rail.hiddenProjects": ProjectList,
  "rail.projectSlots": z.array(z.union([z.literal(":"), ProjectEvidence])).refine(projectListFits),
  "rail.grouping": z.enum(RAIL_GROUPINGS),
  "rail.density": z.enum(RAIL_DENSITIES),
  "rail.scope": z.enum(RAIL_SCOPES),
  "rail.sortBy": z.enum(RAIL_SORTS),
  "rail.harnesses": z.array(z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)).max(64),
  "rail.nav": z.strictObject({ search: z.boolean(), inbox: z.boolean(), pulls: z.boolean(), automations: z.boolean(), setup: z.boolean() }),
  /**
   * The project folders of several repositories the account has seen, by the identity each was first named by
   * (`ProjectFolderRecords`, `settleProjectFolder`): so a project folder keeps one identity on every device and when it
   * gains or loses a repository. Each device adds what it finds; none removes one.
   */
  "projects.folders": z.record(z.string().min(1).max(300), z.object({
    members: z.array(z.string().min(1).max(300)).min(1).max(PROJECT_FOLDER_RECORD_MEMBERS),
    name: z.string().min(1).max(255).optional(),
    at: z.number().int().nonnegative(),
  })).refine((map) => Object.keys(map).length <= PROJECT_FOLDER_RECORDS),
  /** Settings › Keyboard: each command's chord the person set, by command ID; a command not named keeps Mako's. */
  keybindings: z.record(z.string().min(1).max(120), z.string().max(120)).refine((map) => Object.keys(map).length <= 300),
  /**
   * Retired (2026-12-18): the MCP servers older builds shared from every harness's user scope. Nothing reads it; each
   * device clears it once and removes the copies it installed that can't run there (`tools/mcp-legacy.ts`). Kept here
   * so that clearing it is a valid edit.
   */
  "mcp.servers": z.array(AccountMcpServerSchema).max(64),
  /**
   * Mako's own MCP list (`tools/mcp-list-account.ts`): each server by its name, the later edit winning (`at`), a removal
   * kept as `null`; definitions and the names of their values, never a value. Its own key, not `mcp.servers`: a build
   * before this reads that one as harness servers to install, and writes it back as it reads it.
   */
  "mcp.list": z.record(z.string().min(1).max(64), z.object({ server: McpListServerSchema.nullable(), at: z.number() })).refine((map) => Object.keys(map).length <= 64),
  /** Settings › Models: the defaults a new conversation on each harness starts with, by harness. */
  "models.defaults": z.record(z.string().min(1).max(64), SettingsPreferenceSchema).refine((map) => Object.keys(map).length <= 32),
  /**
   * The committed recipes the person approved, by project (`recipeProjectKey`): each text's fingerprint
   * (`recipeFingerprint`), newest last, and when they last approved one. Kept with the account so a cloud machine runs a
   * committed recipe only as the person approved it, and their other Macs don't ask again (`RecipeApprovals`).
   */
  "recipes.approved": RecipeApprovedSchema,
  /**
   * Settings › Usage: the person's own price for each model no list names, by model id (`OwnPriceSchema`), so its
   * tokens have a cost wherever one is worked out, on every device: each figure it's in says "your price".
   */
  "usage.prices": OwnPricesSchema,
} as const

export type PreferenceName = keyof typeof PREFERENCE_SCHEMAS

/**
 * Preferences the host writes on its own, never as the person's edit: one the account refuses is logged, and never said
 * to a window (`PreferenceRefusal`), since the person did nothing to make it.
 */
export const UNSAID_PREFERENCES: readonly PreferenceName[] = ["projects.folders"]

/** Where the account keeps the person's standing rules for each role (`ROLE_RULES`). */
export const ROLE_PREFERENCE = { forFins: "fins.forFins", forLeads: "fins.forLeads", forApexes: "fins.forApexes" } as const satisfies Record<RoleRules, PreferenceName>
export type PreferenceValue<Name extends PreferenceName> = z.infer<(typeof PREFERENCE_SCHEMAS)[Name]>
export const PREFERENCE_NAMES: readonly PreferenceName[] = Object.keys(PREFERENCE_SCHEMAS).filter(isPreferenceName)

/** Whether `key` names a preference this build reads. */
export function isPreferenceName(key: string): key is PreferenceName {
  return Object.hasOwn(PREFERENCE_SCHEMAS, key)
}

/** `value` as `name` holds it, or undefined for none and for a value this build can't read. */
export function readPreference<Name extends PreferenceName>(name: Name, value: JsonValue | null | undefined): PreferenceValue<Name> | undefined {
  if (value === null || value === undefined) return undefined
  const parsed = PREFERENCE_SCHEMAS[name].safeParse(value)
  // SAFETY: `PREFERENCE_SCHEMAS[name]` parses exactly `PreferenceValue<Name>`; TypeScript can't narrow the indexed schema.
  return parsed.success ? (parsed.data as PreferenceValue<Name>) : undefined
}

/** The preferences in effect, by name: each the person's value, or absent for Mako's default. */
export type PreferenceValues = { [Name in PreferenceName]?: PreferenceValue<Name> }

/** An edit the account refused, or one too large to keep that was refused where it was made: never in effect. */
export interface PreferenceRefusal {
  name: PreferenceName
  /** Why, in the person's words. */
  reason: string
  /** The edit's ID (`PreferenceEntry.op`), so a window tells the person once per edit and the log traces it. */
  op: string
}

/**
 * Only the desktop uses the host's existing storage partition for its own path choices. Never an account edit.
 * `refused`: the edits the account refused since this host started, newest last, for windows to say once each.
 */
export type PreferenceSnapshot = PreferenceValues & { localScope?: string; refused?: PreferenceRefusal[] }
