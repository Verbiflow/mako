import { RAIL_DENSITIES, RAIL_GROUPINGS, RAIL_SCOPES, RAIL_SORTS, type RailDensity, type RailGrouping, type RailScope, type RailSortBy } from "@mako/host/contracts/rail-choices"
import { z } from "zod"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { terminalGroupSchema, type TerminalGroup } from "@/lib/terminal-layout"
import { SessionSettingsSchema, SettingsPreferenceSchema, type SessionSettings, type SettingsPreference } from "@mako/sessions/settings"
import { preferenceScope } from "./preference"
import { createHook, createStore } from "@/state/store"
import type { AppshotShortcut } from "@mako/host/contracts/appshot-shortcut"
import { USAGE_WINDOWS, type UsageWindowId } from "@mako/host/contracts/usage-windows"
import type { PreferenceName } from "@mako/host/contracts/preferences"
import type { UnitPrices } from "@mako/host/contracts/usage-ledger"
import { NO_APEX_PLACES, readApexPlaces, type ApexPlaces } from "@mako/host/contracts/apex-places"
import { AppearanceSchema, SavedThemesSchema, type Appearance, type Theme as Palette } from "@mako/host/contracts/appearance"
import { paintAppearance, themePainted, withoutTransitions } from "@/state/appearance"

/**
 * Durable UI preferences. Written through a microtask-batched save so that
 * dragging a panel divider does not hit localStorage on every frame.
 */

export type Theme = "dark" | "light" | "system"

/** What the left rail is showing: your conversations, or the project. */
export type RailMode = "threads" | "agents" | "files"

export { RAIL_DENSITIES, RAIL_GROUPINGS, type RailDensity, type RailGrouping, type RailScope, type RailSortBy }

interface PreferenceStringMap {
  [key: string]: string
}

/** Dragged companion-card widths, keyed by surface id. */
interface SurfaceWidthMap {
  [surfaceId: string]: number
}

export interface Prefs {
  soundEnabled: boolean
  soundVolume: number
  theme: Theme
  railOpen: boolean
  railWidth: number
  /** Dragged companion-card widths, per surface id — a spatial habit. */
  surfaceWidths: SurfaceWidthMap
  surfaceHeights: SurfaceWidthMap
  /** What the right rail's toggle reopens. Tab ids don't survive a relaunch. */
  lastCompanion: string | null
  /**
   * The right rail's surface the person chose while an Apex was on screen, by its Thread: an Apex opens on its
   * Overview until they pick another there, and that Thread keeps the pick.
   */
  apexCompanions: PreferenceStringMap
  /** `provider/id` keys, most recent first. */
  favoriteModels: string[]
  recentModels: string[]
  showThinking: boolean
  denseTools: boolean
  /** An Original button on each answer and marker, for reading the bytes a harness wrote, and where Mako continued a turn: a debugging aid, off by default. */
  showOriginals: boolean
  railMode: RailMode
  railScope: RailScope
  railSortBy: RailSortBy
  railGrouping: RailGrouping
  railDensity: RailDensity
  providerModes: PreferenceStringMap
  /**
   * Enter during a running turn steers it when the provider can; Cmd/Ctrl+Enter
   * then queues for after the turn. Off swaps the two.
   */
  steerOnEnter: boolean
  /**
   * What Quit does while agents work: ask each time, keep them running on this Mac, or hand them to the cloud. Never
   * "stop": a remembered choice must not end work the person can't see.
   */
  quitWithAgents: "ask" | "keep" | "hand-off"
  /**
   * What Quit does on a Mac: close the windows and keep Mako in the menu bar, its host and agents at work, or quit it
   * completely, the host too, agents' turns paused for the next start to continue (docs/updates-and-exit.md).
   */
  whenQuit: "menu-bar" | "quit"
  collapsedGroups: string[]
  collapsedDirs: string[]
  /** Folders open in the project tree. Keys are folded paths, not path prefixes. */
  openDirs: string[]
  autoOpenDiff: boolean
  /** Changes as one scrolling review of every file, or a staging tree with one file's diff. */
  changesView: "review" | "files"
  diffStyle: "unified" | "split"
  wrapDiff: boolean
  /** How Files lists changes: the folded tree, or one row per folder with its files under it. */
  filesView: "tree" | "folders"
  /** Changes keeps test files (`lib/test-files.ts`) out of its list, counted on one quiet line that shows them. */
  foldTestFiles: boolean
  /** New Threads start in their own Git worktree instead of the project folder. */
  newThreadsInWorktree: boolean
  /** Where Open project clones repositories and makes new projects; unset, where most recent projects are. */
  cloneInto?: string
  /** Open project's scan of this Mac looks in Desktop, Documents and Downloads too, which macOS guards. */
  scanGuardedFolders: boolean
  /** How a worktree's branch last landed in each project, by its main checkout: `merge` or `pull`. */
  landWith: PreferenceStringMap
  /** Archiving a Thread removes its worktree too, once its work is in its project's branch and nothing is left uncommitted. */
  removeLandedOnArchive: boolean
  selectedDiffs: PreferenceStringMap
  /** Project placement, hiding and pinning by independent Threads filed in that project. */
  railProjectSlots: string[]
  railHiddenProjects: string[]
  railProjectPins: string[]
  /** Thread IDs in pin order. A native row without a Thread can only be pinned locally. */
  railPins: string[]
  pinnedThreads: string[]
  pinnedProjects: string[]
  localProjectOrder: string[]
  /** Projects kept out of the rail's project list, by folder; working in one brings it back. */
  hiddenProjects: string[]
  /** Apexes whose every Fin in play shows under them, by Thread; the rest show only the Fins that need the person. */
  openApexes: string[]
  /** The rail's Apexes as the person arranged them: folders, their order and the sort (`rail.apexes`, which follows the account). */
  railApexes: ApexPlaces
  /** Agents may add the person's and a project's skills without asking (`agents.addTools`, which follows the account). */
  agentsAddTools: boolean
  /** The same for servers on Mako's MCP list (`agents.addServers`), rule layers (`agents.editRules`) and hooks (`agents.editHooks`). */
  agentsAddServers: boolean
  agentsEditRules: boolean
  agentsEditHooks: boolean
  /** Settings › Usage: spend an account's reset by itself at a limit that would hold work for hours (`limits.autoReset`). */
  autoResetCredits: boolean
  /**
   * The palette the theme wears (`appearance`, which follows the account; `contracts/appearance.ts`): none for Mako's
   * own. The host selects the palette once it knows the account.
   */
  appearance: Appearance | null
  /** The palettes the person keeps by name (`appearance.saved`). */
  savedThemes: Palette[]
  /** Which of the rail's top rows show (Customize sidebar); New thread always does. */
  railNav: RailNav
  /** Finish setting up: open or folded above the footer, or put away (then it's in the palette and the account menu). */
  setupChecklist: { open: boolean; putAway: boolean }
  /** When Automations was last opened: a run that failed after it counts in the Inbox. */
  automationsSeenAt: number
  /** Harnesses shown in the Agents rail. Empty means all of them. */
  agentHarnessFilter: string[]
  /** The composer's chosen agent, kept across launches. */
  composerHarness?: string
  /** Defaults for new conversations saved in Settings › Models; without one, Mako's (`harness-defaults.ts`). */
  providerSettings: Record<string, SettingsPreference>
  /** Pending selections scoped to a workspace draft or a single conversation. */
  settingsOverrides: Record<string, SessionSettings>
  /** Explicit option edits per model and conversation; new drafts also remember harness defaults. */
  modelSettings: Record<string, SessionSettings>
  keybindings: PreferenceStringMap
  terminalFontSize: number
  terminalFontFamily: string
  terminalGroups: TerminalGroup[]
  terminalPaneSizes: SurfaceWidthMap
  terminalOptionAsMeta: "auto" | "on" | "off"
  /** Your names for threads, by path — native stores don't take renames. */
  titleOverrides: PreferenceStringMap
  /** Dismissed saved-message occurrences; presentation only, never delivery state. */
  dismissedRecoveryRequests: PreferenceStringMap
  /** "Warn me at N% left", by `harness:account`; an account not named warns at a tenth left (`WARN_AT_PERCENT_LEFT`). */
  accountWarnAt: SurfaceWidthMap
  /** Your names for persistent terminal sessions, by daemon id. */
  terminalTitles: PreferenceStringMap
  /** Overrides the host's default commit-drafting prompt. */
  commitPrompt?: string
  /** How hard a commit draft reads: the diff once, or the diff and the source where it's unclear. */
  commitAnalysis: "fast" | "deep"
  /** What Settings › Usage measures in, and over which window. */
  usageMetric: "cost" | "tokens"
  usageWindow: UsageWindowId
  /** What one credit or ACU costs the person in USD, as they set it in Settings › Usage; a unit without one is shown in its unit only. */
  unitPrices: UnitPrices
  commitModel?: string
  externalEditor?: string
  /** Desktop banners while Mako is in the background. */
  notifyDesktop: boolean
  /** Which outcomes interrupt: an answer ready, an agent needing you, a failed run. */
  notifyReady: boolean
  notifyAsk: boolean
  notifyFailed: boolean
  /** Threads with something unseen, counted on the app icon. */
  badgeCount: boolean
  /** The Appshot shortcut is on (Settings › Shortcuts). Off until the person turns it on. */
  appshotShortcutOn: boolean
  /** Its keys, kept while it is off. */
  appshotShortcut: AppshotShortcut
  /** After a capture, bring Mako forward instead of staying in the app. */
  appshotThenMako: boolean
}

/** A price the person set for a unit; one that isn't a dollar amount is dropped, leaving the unit unpriced. */
const UnitPriceSchema = z.number().nonnegative().finite().optional().catch(undefined)
const UnitPricesSchema = z.object({ credits: UnitPriceSchema, ACUs: UnitPriceSchema }).catch({})

// Desktop keeps the old window file intact. Its account values and pins have no verifiable owner.
const desktop = !!globalThis.window?.mako
const PREVIOUS_KEY = "mako.prefs.v1"
const KEY = desktop ? "mako.prefs.v2" : PREVIOUS_KEY
const LEGACY_KEY = "pi.prefs.v1"

/**
 * The Appshot shortcut until the person picks one: both Shift keys. Here with the desk's other preferences, not in
 * `contracts/appshot-shortcut.ts`, whose clash rules carry macOS's own shortcuts (`macos-shortcuts.ts`): the desk's
 * start reads its preferences and none of those.
 */
export const DEFAULT_APPSHOT_SHORTCUT: AppshotShortcut = { kind: "modifiers", modifier: "shift" }

const defaults: Prefs = {
  soundEnabled: false,
  soundVolume: 0.25,
  theme: "dark",
  railOpen: true,
  railWidth: 264,
  surfaceWidths: {},
  surfaceHeights: {},
  lastCompanion: "changes",
  apexCompanions: {},
  favoriteModels: [],
  recentModels: [],
  showThinking: true,
  denseTools: false,
  showOriginals: false,
  railMode: "threads",
  railScope: "all",
  railSortBy: "recent",
  railGrouping: "apexes",
  railDensity: "detailed",
  landWith: {},
  removeLandedOnArchive: false,
  providerModes: {},
  steerOnEnter: true,
  quitWithAgents: "ask",
  whenQuit: "menu-bar",
  collapsedGroups: [],
  collapsedDirs: [],
  openDirs: [],
  autoOpenDiff: true,
  changesView: "files",
  diffStyle: "unified",
  wrapDiff: false,
  filesView: "tree",
  foldTestFiles: false,
  commitAnalysis: "fast",
  usageMetric: "cost",
  usageWindow: "month",
  unitPrices: {},
  newThreadsInWorktree: false,
  scanGuardedFolders: false,
  selectedDiffs: {},
  railProjectSlots: [],
  railHiddenProjects: [],
  railProjectPins: [],
  railPins: [],
  pinnedThreads: [],
  pinnedProjects: [],
  localProjectOrder: [],
  hiddenProjects: [],
  openApexes: [],
  railApexes: NO_APEX_PLACES,
  agentsAddTools: false,
  agentsAddServers: false,
  agentsEditRules: false,
  agentsEditHooks: false,
  autoResetCredits: true,
  appearance: null,
  savedThemes: [],
  railNav: { search: true, inbox: true, pulls: true, automations: true, setup: false },
  setupChecklist: { open: true, putAway: false },
  automationsSeenAt: Date.now(),
  agentHarnessFilter: [],
  providerSettings: {},
  settingsOverrides: {},
  modelSettings: {},
  keybindings: {},
  terminalFontSize: 12,
  terminalFontFamily: "",
  terminalGroups: [],
  terminalPaneSizes: {},
  terminalOptionAsMeta: "auto",
  titleOverrides: {},
  terminalTitles: {},
  dismissedRecoveryRequests: {},
  accountWarnAt: {},
  notifyDesktop: true,
  notifyReady: true,
  notifyAsk: true,
  notifyFailed: true,
  badgeCount: true,
  appshotShortcutOn: false,
  appshotShortcut: DEFAULT_APPSHOT_SHORTCUT,
  appshotThenMako: false,
}

const RAIL_VIEW = [
  ["rail.grouping", "railGrouping"],
  ["rail.density", "railDensity"],
  ["rail.sortBy", "railSortBy"],
  ["rail.scope", "railScope"],
  ["rail.harnesses", "agentHarnessFilter"],
  ["rail.nav", "railNav"],
] as const

/** Local storage has no account identity. Only the host can restore these fields on the desk. */
export const FOLLOWED = [
  ["theme", "theme"],
  ["appearance", "appearance"],
  ["appearance.saved", "savedThemes"],
  ["keybindings", "keybindings"],
  ["models.defaults", "providerSettings"],
  ["rail.apexes", "railApexes"],
  ["rail.projectSlots", "railProjectSlots"],
  ["rail.hiddenProjects", "railHiddenProjects"],
  ["rail.projectPins", "railProjectPins"],
  ["rail.pins", "railPins"],
  ...RAIL_VIEW,
  ["agents.addTools", "agentsAddTools"],
  ["agents.addServers", "agentsAddServers"],
  ["agents.editRules", "agentsEditRules"],
  ["agents.editHooks", "agentsEditHooks"],
  ["limits.autoReset", "autoResetCredits"],
] as const satisfies readonly (readonly [PreferenceName, keyof Prefs])[]

export function followedDefault<Key extends typeof FOLLOWED[number][1]>(key: Key, local: boolean): Prefs[Key] {
  return local && RAIL_VIEW.some(([, field]) => field === key) ? initial[key] : defaults[key]
}

interface JsonObject {
  [key: string]: JsonValue
}

type JsonValue = null | boolean | number | string | JsonObject | JsonValue[]
type StoredValue = JsonValue | undefined

function isJsonObject(value: StoredValue): value is JsonObject {
  return Object(value) === value && !Array.isArray(value)
}

function isJsonArray(value: StoredValue): value is JsonValue[] {
  return Array.isArray(value)
}

function isJsonString(value: StoredValue): value is string {
  return Object.prototype.toString.call(value) === "[object String]"
}

function isJsonNumber(value: StoredValue): value is number {
  return (
    Object.prototype.toString.call(value) === "[object Number]" &&
    Number.isFinite(Number(value))
  )
}

function isJsonBoolean(value: StoredValue): value is boolean {
  return Object.prototype.toString.call(value) === "[object Boolean]"
}

function readOptionalString(value: StoredValue): string | undefined {
  return isJsonString(value) ? value : undefined
}

function readComposerHarness(value: StoredValue): string | undefined {
  const harness = readOptionalString(value)
  return harness === "pi" ? "devin" : harness
}

function readNumber(value: StoredValue, fallback: number): number {
  return isJsonNumber(value) ? value : fallback
}

function readBoolean(value: StoredValue, fallback: boolean): boolean {
  return isJsonBoolean(value) ? value : fallback
}

function readChoice<const Choice extends string>(
  value: StoredValue,
  choices: readonly Choice[],
  fallback: Choice
): Choice {
  if (!isJsonString(value)) return fallback
  return choices.find((choice) => choice === value) ?? fallback
}

function readStringList(value: StoredValue, fallback: string[]): string[] {
  if (!isJsonArray(value) || !value.every(isJsonString)) return fallback
  return value
}

function readNumberRecord(value: StoredValue): SurfaceWidthMap {
  if (!isJsonObject(value)) return {}
  const record: SurfaceWidthMap = {}
  for (const [key, entry] of Object.entries(value)) {
    if (isJsonNumber(entry)) record[key] = entry
  }
  return record
}

function readStringRecord(value: StoredValue): PreferenceStringMap {
  if (!isJsonObject(value)) return {}
  const record: PreferenceStringMap = {}
  for (const [key, entry] of Object.entries(value)) {
    if (isJsonString(entry)) record[key] = entry
  }
  return record
}

function readProviderSettings(value: StoredValue): Prefs["providerSettings"] {
  const result: Prefs["providerSettings"] = {}
  if (!isJsonObject(value)) return result
  for (const [key, entry] of Object.entries(value)) {
    const parsed = SettingsPreferenceSchema.safeParse(entry)
    if (parsed.success) result[key] = parsed.data
  }
  return result
}

/** A `settingsOverrides` key for a workspace's next new conversation: `[harness, "new", cwd]`. */
function isNewConversationKey(key: string): boolean {
  try {
    const parsed: JsonValue = JSON.parse(key)
    return Array.isArray(parsed) && parsed[1] === "new"
  } catch {
    return false
  }
}

function readSettingsOverrides(value: StoredValue): Prefs["settingsOverrides"] {
  if (!isJsonObject(value)) return {}
  const result: Prefs["settingsOverrides"] = {}
  for (const [key, entry] of Object.entries(value)) {
    const parsed = SessionSettingsSchema.safeParse(entry)
    if (parsed.success) result[key] = parsed.data
  }
  return result
}

/** One-shot migration from the inspector-era width and open state. */
function readSurfaceWidths(value: JsonObject): SurfaceWidthMap {
  const stored = readNumberRecord(value.surfaceWidths)
  if (Object.keys(stored).length > 0) return stored
  const seeded: SurfaceWidthMap = {}
  if (isJsonNumber(value.inspectorWidth)) seeded.changes = value.inspectorWidth
  return seeded
}

function readLastCompanion(value: JsonObject): string | null {
  if (isJsonString(value.lastCompanion)) return value.lastCompanion
  if (value.lastCompanion === null || value.inspectorOpen === false) return null
  if (isJsonString(value.inspectorTab)) return value.inspectorTab
  return defaults.lastCompanion
}

/** The rail's top rows the person can keep or drop, in the order they show. */
export const RAIL_NAV = ["search", "inbox", "pulls", "automations", "setup"] as const
export type RailNavId = (typeof RAIL_NAV)[number]
/** Each row's choice; one not kept (or a damaged one) is its default: every row but Setup shows. */
const RailNavSchema = z
  .object({
    search: z.boolean().catch(true).default(true),
    inbox: z.boolean().catch(true).default(true),
    pulls: z.boolean().catch(true).default(true),
    automations: z.boolean().catch(true).default(true),
    setup: z.boolean().catch(false).default(false),
  })
  .catch({ search: true, inbox: true, pulls: true, automations: true, setup: false })
export type RailNav = z.infer<typeof RailNavSchema>
/** When Automations was last opened; none kept counts only what fails from now on. */
const SeenAtSchema = z.number().nonnegative().catch(() => Date.now())
const SetupChecklistSchema = z.object({ open: z.boolean().catch(true), putAway: z.boolean().catch(false) }).catch({ open: true, putAway: false })

/** A list of Thread ids the rail keeps a choice for; what isn't one is dropped, and a damaged list is none. */
const ThreadIdListSchema = z.array(z.string().min(1).max(256)).max(500).catch([])

const AppshotShortcutSchema = z.union([
  z.object({ kind: z.literal("modifiers"), modifier: z.enum(["shift", "command", "option", "control"]) }),
  z.object({ kind: z.literal("keys"), chord: z.string().min(1).max(64) }),
])

function readAppshotShortcut(value: StoredValue): AppshotShortcut {
  const parsed = AppshotShortcutSchema.safeParse(value)
  return parsed.success ? parsed.data : defaults.appshotShortcut
}

function readLocalPaths(value: JsonObject) {
  return {
    pinnedThreads: readStringList(value.pinnedThreads, []),
    pinnedProjects: readStringList(value.pinnedProjects, []),
    hiddenProjects: readStringList(value.hiddenProjects, []),
    localProjectOrder: readStringList(value.localProjectOrder, []),
  }
}

function parsePrefs(value: JsonValue): Prefs | null {
  if (!isJsonObject(value)) return null
  const prefs: Prefs = {
    soundEnabled: readBoolean(value.soundEnabled, defaults.soundEnabled),
    soundVolume: Math.max(
      0,
      Math.min(1, readNumber(value.soundVolume, defaults.soundVolume))
    ),
    theme: readChoice(value.theme, ["dark", "light", "system"], defaults.theme),
    railOpen: readBoolean(value.railOpen, defaults.railOpen),
    railWidth: readNumber(value.railWidth, defaults.railWidth),
    surfaceWidths: readSurfaceWidths(value),
    surfaceHeights: readNumberRecord(value.surfaceHeights),
    lastCompanion: readLastCompanion(value),
    apexCompanions: readStringRecord(value.apexCompanions),
    favoriteModels: readStringList(
      value.favoriteModels,
      defaults.favoriteModels
    ),
    recentModels: readStringList(value.recentModels, defaults.recentModels),
    showThinking: readBoolean(value.showThinking, defaults.showThinking),
    denseTools: readBoolean(value.denseTools, defaults.denseTools),
    showOriginals: readBoolean(value.showOriginals, defaults.showOriginals),
    railMode: readChoice(
      value.railMode,
      ["threads", "agents", "files"],
      defaults.railMode
    ),
    railScope: readChoice(
      value.railScope,
      RAIL_SCOPES,
      defaults.railScope
    ),
    railSortBy: readChoice(
      value.railSortBy,
      RAIL_SORTS,
      defaults.railSortBy
    ),
    collapsedGroups: readStringList(
      value.collapsedGroups,
      defaults.collapsedGroups
    ),
    collapsedDirs: readStringList(value.collapsedDirs, defaults.collapsedDirs),
    openDirs: readStringList(value.openDirs, defaults.openDirs),
    autoOpenDiff: readBoolean(value.autoOpenDiff, defaults.autoOpenDiff),
    // Review is the default for new installs; an install from before the
    // choice existed keeps the staging tree it already knows.
    changesView: readChoice(value.changesView, ["review", "files"], "files"),
    diffStyle: readChoice(value.diffStyle, ["unified", "split"], defaults.diffStyle),
    wrapDiff: readBoolean(value.wrapDiff, defaults.wrapDiff),
    filesView: readChoice(value.filesView, ["tree", "folders"], defaults.filesView),
    foldTestFiles: readBoolean(value.foldTestFiles, defaults.foldTestFiles),
    commitAnalysis: readChoice(value.commitAnalysis, ["fast", "deep"], defaults.commitAnalysis),
    usageMetric: readChoice(value.usageMetric, ["cost", "tokens"], defaults.usageMetric),
    usageWindow: readChoice(value.usageWindow, USAGE_WINDOWS, defaults.usageWindow),
    unitPrices: UnitPricesSchema.parse(value.unitPrices),
    newThreadsInWorktree: readBoolean(value.newThreadsInWorktree, defaults.newThreadsInWorktree),
    cloneInto: readOptionalString(value.cloneInto)?.slice(0, 1024),
    scanGuardedFolders: readBoolean(value.scanGuardedFolders, defaults.scanGuardedFolders),
    selectedDiffs: readStringRecord(value.selectedDiffs),
    railProjectSlots: defaults.railProjectSlots,
    railHiddenProjects: defaults.railHiddenProjects,
    railProjectPins: defaults.railProjectPins,
    railPins: defaults.railPins,
    ...readLocalPaths(value),
    openApexes: ThreadIdListSchema.parse(value.openApexes),
    railApexes: readApexPlaces(value.railApexes),
    agentsAddTools: readBoolean(value.agentsAddTools, defaults.agentsAddTools),
    agentsAddServers: readBoolean(value.agentsAddServers, defaults.agentsAddServers),
    agentsEditRules: readBoolean(value.agentsEditRules, defaults.agentsEditRules),
    agentsEditHooks: readBoolean(value.agentsEditHooks, defaults.agentsEditHooks),
    autoResetCredits: readBoolean(value.autoResetCredits, defaults.autoResetCredits),
    // Parsed only when one is kept: Mako's own palette, the default, reads nothing at start.
    appearance: value.appearance === undefined || value.appearance === null ? null : (AppearanceSchema.safeParse(value.appearance).data ?? null),
    savedThemes: value.savedThemes === undefined ? [] : (SavedThemesSchema.safeParse(value.savedThemes).data ?? []),
    railNav: RailNavSchema.parse(value.railNav),
    setupChecklist: SetupChecklistSchema.parse(value.setupChecklist),
    // A desk from before this counts only what fails from now on, not every run that ever failed.
    automationsSeenAt: SeenAtSchema.parse(value.automationsSeenAt),
    agentHarnessFilter: readStringList(
      value.agentHarnessFilter,
      defaults.agentHarnessFilter
    ),
    composerHarness: readComposerHarness(value.composerHarness),
    railGrouping: readChoice(value.railGrouping, RAIL_GROUPINGS, defaults.railGrouping),
    railDensity: readChoice(value.railDensity, RAIL_DENSITIES, defaults.railDensity),
    landWith: readStringRecord(value.landWith),
    removeLandedOnArchive: readBoolean(value.removeLandedOnArchive, defaults.removeLandedOnArchive),
    providerModes: readStringRecord(value.providerModes),
    steerOnEnter: readBoolean(value.steerOnEnter, defaults.steerOnEnter),
    quitWithAgents: readChoice(value.quitWithAgents, ["ask", "keep", "hand-off"], defaults.quitWithAgents),
    whenQuit: readChoice(value.whenQuit, ["menu-bar", "quit"], defaults.whenQuit),
    providerSettings: readProviderSettings(value.providerSettings),
    settingsOverrides: readSettingsOverrides(value.settingsOverrides),
    modelSettings: Object.fromEntries(Object.entries(readSettingsOverrides(value.modelSettings)).slice(-256)),
    keybindings: readStringRecord(value.keybindings),
    terminalFontSize: Math.min(24, Math.max(10, readNumber(value.terminalFontSize, defaults.terminalFontSize))),
    terminalFontFamily: (readOptionalString(value.terminalFontFamily) ?? "").slice(0, 200),
    terminalGroups: z.array(terminalGroupSchema).max(24).catch([]).parse(value.terminalGroups),
    terminalPaneSizes: readNumberRecord(value.terminalPaneSizes),
    terminalOptionAsMeta: readChoice(
      value.terminalOptionAsMeta,
      ["auto", "on", "off"],
      defaults.terminalOptionAsMeta
    ),
    titleOverrides: readStringRecord(value.titleOverrides),
    terminalTitles: readStringRecord(value.terminalTitles),
    dismissedRecoveryRequests: readStringRecord(value.dismissedRecoveryRequests),
    accountWarnAt: readNumberRecord(value.accountWarnAt),
    commitPrompt: readOptionalString(value.commitPrompt),
    commitModel: readOptionalString(value.commitModel),
    externalEditor: readOptionalString(value.externalEditor),
    notifyDesktop: readBoolean(value.notifyDesktop, defaults.notifyDesktop),
    notifyReady: readBoolean(value.notifyReady, defaults.notifyReady),
    notifyAsk: readBoolean(value.notifyAsk, defaults.notifyAsk),
    notifyFailed: readBoolean(value.notifyFailed, defaults.notifyFailed),
    badgeCount: readBoolean(value.badgeCount, defaults.badgeCount),
    appshotShortcutOn: readBoolean(value.appshotShortcutOn, defaults.appshotShortcutOn),
    appshotShortcut: readAppshotShortcut(value.appshotShortcut),
    appshotThenMako: readBoolean(value.appshotThenMako, defaults.appshotThenMako),
  }

  // The rail redesigned around showing every folder; a "workspace" scope
  // persisted under the old design would silently narrow it. One flip.
  if (value.railScopeMigrated !== true) prefs.railScope = "all"
  // Apexes on top and Threads below became the rail's default (2026-11-30); "By project", the old default, was kept by
  // every window that ever saved its prefs, so it's moved once and stays a choice in the rail's view menu.
  if (value.railOrganiseMigrated !== true && prefs.railGrouping === "project") prefs.railGrouping = "apexes"
  // A model picked for one new conversation used to become its harness's
  // default everywhere, so nobody ever reached Mako's newer defaults. Those
  // picks are dropped once; a default is now only what Settings › Models saves.
  if (value.harnessDefaultsReset !== true) {
    prefs.providerSettings = {}
    prefs.settingsOverrides = Object.fromEntries(
      Object.entries(prefs.settingsOverrides).filter(([key]) => !isNewConversationKey(key))
    )
  }
  return prefs
}

function load(): Prefs {
  try {
    const raw = localStorage.getItem(KEY) ?? (desktop ? localStorage.getItem(PREVIOUS_KEY) : null) ?? localStorage.getItem(LEGACY_KEY)
    if (!raw) return defaults
    const parsed: JsonValue = JSON.parse(raw)
    return parsePrefs(parsed) ?? defaults
  } catch {
    return defaults
  }
}

const initial = load()
const accountDefaults = desktop ? Object.fromEntries(FOLLOWED.map(([, key]) => [key, followedDefault(key, true)])) : {}
export const prefsStore = createStore<Prefs>({ ...initial, ...accountDefaults })
export const usePrefs = createHook(prefsStore)

// Paths never go to the host. The original unowned lists only belong to the signed-out desktop.
function localPaths(prefs: Prefs) {
  const { pinnedThreads, pinnedProjects, hiddenProjects, localProjectOrder } = prefs
  return { pinnedThreads, pinnedProjects, hiddenProjects, localProjectOrder }
}

let paths = localPaths(initial)
export function restoreLocalPaths(scope: string | undefined): void {
  if (!desktop) return
  paths = localPaths(scope === "local" ? initial : defaults)
  try {
    const raw = scope && localStorage.getItem("mako.rail.paths." + scope)
    if (raw) {
      const stored: JsonValue = JSON.parse(raw)
      if (isJsonObject(stored)) paths = readLocalPaths(stored)
    }
  } catch {
    // A damaged list has no authority over another partition.
  }
  prefsStore.set(paths)
}

prefsStore.subscribe(() => {
  const { localScope: partition, generation } = preferenceScope.get()
  if (!desktop || !generation || !partition) return
  const next = localPaths(prefsStore.get())
  if (next.pinnedThreads === paths.pinnedThreads && next.pinnedProjects === paths.pinnedProjects &&
      next.hiddenProjects === paths.hiddenProjects && next.localProjectOrder === paths.localProjectOrder) return
  paths = next
  try {
    localStorage.setItem("mako.rail.paths." + partition, JSON.stringify(paths))
  } catch {
    // Keep the window's choices even if storage is full.
  }
})

/**
 * Each window's preferences live in one shared `localStorage` record, which every window of this origin reads at start
 * and writes as the person changes something. A window writes only the fields it changed, over the record as storage
 * holds it now, and takes every field another window changed from its `storage` event: so a window that has been open
 * a while never writes its older copy of a field over a newer one it didn't touch. It used to write its whole copy on
 * any change while taking only seven fields from the others, and a setting changed in one window reverted the next
 * time another saved anything.
 *
 * On the desktop, the account's preferences (`FOLLOWED`) are the host's, and the rail's path lists are kept per account
 * (`mako.rail.paths.<scope>`): neither is this record's. The rail's account placements are never read from it.
 */
const NOT_KEPT = new Set<keyof Prefs>(["railProjectSlots", "railHiddenProjects", "railProjectPins", "railPins"])
const notThisRecords = (key: keyof Prefs) => NOT_KEPT.has(key) || (desktop && (key in accountDefaults || key in localPaths(defaults)))
/** Every field `parsePrefs` reads, the optional ones too, so a new one is kept without being listed here. */
const KEPT = fieldsOf(parsePrefs({}) ?? defaults).filter((key) => !notThisRecords(key))
const said = (value: Prefs[keyof Prefs]) => JSON.stringify(value) ?? "undefined"
/** Each kept field as this window last read it from the record or wrote it there. */
const known = new Map<keyof Prefs, string>(KEPT.map((key) => [key, said(initial[key])]))
const MIGRATED = { railScopeMigrated: true, railOrganiseMigrated: true, openCodeProviderDefaultMigrated: true, harnessDefaultsReset: true }

/** The record as storage holds it now; with none yet (a first start, or one before this key), this window's whole copy. */
function storedRecord(): JsonObject {
  try {
    const raw = localStorage.getItem(KEY)
    const parsed: JsonValue = raw ? JSON.parse(raw) : null
    if (isJsonObject(parsed)) return parsed
  } catch {
    // A damaged record is replaced by this window's copy below.
  }
  const whole: JsonValue = JSON.parse(JSON.stringify({ ...prefsStore.get(), ...accountDefaults, ...(desktop && localPaths(initial)) }))
  return isJsonObject(whole) ? whole : {}
}

function fieldsOf(prefs: Prefs): (keyof Prefs)[] {
  // SAFETY: `prefs` is a `Prefs` that `parsePrefs` built with exactly its fields, so each key it has is one.
  return Object.keys(prefs) as (keyof Prefs)[]
}

let queued = false
globalThis.window?.addEventListener?.("storage", (event) => {
  if (event.key !== KEY || !event.newValue) return
  let next: Prefs | null
  try {
    next = parsePrefs(JSON.parse(event.newValue))
  } catch {
    return
  }
  if (!next) return
  const changed: Partial<Prefs> = {}
  for (const key of KEPT) {
    const value = said(next[key])
    if (value === known.get(key)) continue
    known.set(key, value)
    Object.assign(changed, { [key]: next[key] })
  }
  if (Object.keys(changed).length) prefsStore.set(changed)
})
prefsStore.subscribe(() => {
  if (queued) return
  queued = true
  queueMicrotask(() => {
    queued = false
    const prefs = prefsStore.get()
    const changed = KEPT.filter((key) => said(prefs[key]) !== known.get(key))
    if (!changed.length) return
    try {
      const record = storedRecord()
      for (const key of changed) {
        known.set(key, said(prefs[key]))
        const value = said(prefs[key])
        if (value === "undefined") delete record[key]
        else record[key] = JSON.parse(value) satisfies JsonValue
      }
      localStorage.setItem(KEY, JSON.stringify({ ...record, ...MIGRATED }))
    } catch {
      // A full or disabled store is not worth interrupting the session for.
    }
  })
})

export function setPref<K extends keyof Prefs>(key: K, value: Prefs[K]) {
  prefsStore.set((prefs) => ({ ...prefs, [key]: value }))
}

/**
 * Every preference that is a switch, derived rather than listed.
 *
 * The list used to be written out by hand, so adding a boolean preference and
 * then trying to toggle it was a type error in an unrelated file — which is
 * exactly the kind of friction that ends with someone reaching past the helper.
 */
// `-?` matters: an optional preference makes its mapped value `K | undefined`,
// and `undefined` is not a key.
type BooleanPref = {
  [K in keyof Prefs]-?: Prefs[K] extends boolean ? K : never
}[keyof Prefs]

/** Only a deliberate pin can add a Thread to the account. Never offer an existing file path. */
export function togglePinned(path: string | undefined, thread: string | undefined) {
  const { pinnedThreads, railPins } = prefsStore.get()
  if (path && pinnedThreads.includes(path)) {
    setPref("pinnedThreads", pinnedThreads.filter((entry) => entry !== path))
    if (!thread || !railPins.includes(thread)) return
  }
  if (thread && ThreadIdSchema.safeParse(thread).success) {
    setPref("railPins", railPins.includes(thread) ? railPins.filter((id) => id !== thread) : [thread, ...railPins].slice(0, 400))
  } else if (path) setPref("pinnedThreads", [path, ...pinnedThreads])
}

export function togglePref(key: BooleanPref) {
  setPref(key, !prefsStore.get()[key])
}

export function toggleGroupCollapsed(key: string) {
  const current = prefsStore.get().collapsedGroups
  prefsStore.set({
    collapsedGroups: current.includes(key)
      ? current.filter((entry) => entry !== key)
      : [...current, key],
  })
}

/** Customize sidebar: shows the top row `id`, or drops it. */
export function setRailNav(id: RailNavId, shown: boolean) {
  prefsStore.set((prefs) => ({ railNav: { ...prefs.railNav, [id]: shown } }))
}

export function setSetupChecklist(change: Partial<Prefs["setupChecklist"]>) {
  prefsStore.set((prefs) => ({ setupChecklist: { ...prefs.setupChecklist, ...change } }))
}

/** Opens an Apex in the rail to every Fin in play, or folds it back to the Fins that need the person. */
export function toggleApexOpen(thread: string, open = !prefsStore.get().openApexes.includes(thread)) {
  const current = prefsStore.get().openApexes.filter((entry) => entry !== thread)
  prefsStore.set({ openApexes: open ? [thread, ...current].slice(0, 500) : current })
}

export function modelKey(provider: string, id: string) {
  return `${provider}/${id}`
}

export function toggleFavoriteModel(key: string) {
  const current = prefsStore.get().favoriteModels
  prefsStore.set({
    favoriteModels: current.includes(key)
      ? current.filter((entry) => entry !== key)
      : [key, ...current],
  })
}

export function noteModelUse(key: string) {
  const current = prefsStore.get().recentModels.filter((entry) => entry !== key)
  prefsStore.set({ recentModels: [key, ...current].slice(0, 8) })
}

/** Apply the resolved theme class, and the palette it wears, to <html>. Returns a disposer. */
export function bindTheme(): () => void {
  const media = window.matchMedia("(prefers-color-scheme: light)")
  // Every change of prefs comes here: the palette is painted only when it's a different one.
  let appearance: Prefs["appearance"] | undefined
  const paint = () => {
    const prefs = prefsStore.get()
    const light = prefs.theme === "light" || (prefs.theme === "system" && media.matches)
    const root = document.documentElement
    if (root.classList.contains("light") !== light) {
      withoutTransitions(() => {
        root.classList.toggle("light", light)
        root.style.colorScheme = light ? "light" : "dark"
      })
      themePainted()
    } else root.style.colorScheme = light ? "light" : "dark"
    if (prefs.appearance !== appearance) {
      appearance = prefs.appearance
      paintAppearance(appearance)
    }
  }
  paint()
  const off = prefsStore.subscribe(paint)
  media.addEventListener("change", paint)
  return () => {
    off()
    media.removeEventListener("change", paint)
  }
}
