import { z } from "zod"
import { machineCall, NOT_THE_PERSON } from "../base/host-client.js"
import type { MethodTable } from "../base/methods.js"
import type { AgentCaller } from "../contracts/agents.js"
import type { JsonValue } from "../contracts/json.js"
import { appearanceBackground, appearanceName, appearanceSidebar, BACKGROUNDS, LOOKS, lookNamed, SIDEBARS, builtInTheme, BUILT_IN_THEMES, MAKO_THEME, PaletteSeedsSchema, SAVED_THEMES_MAX, seededTheme, ThemeModeSchema, ThemeNameSchema, themeProblems, type Appearance, type Theme } from "../contracts/appearance.js"
import { readPreference } from "../contracts/preferences.js"
import type { AppearanceGetInput, AppearanceResult, AppearanceSetInput } from "../contracts/thread-tools.js"

export interface AppearanceToolDeps {
  /** The conversation a Session's agent runs in here. */
  conversationOf(session: string): string | undefined
  /** The Thread's title as the rail shows it, for "Theme set by …". */
  titleOf(conversation: string): string | undefined
  /** A host call through the table every client calls: the preferences read and set as Settings reads and sets them. */
  invoke(channel: string, args: unknown[]): Promise<JsonValue | undefined>
  /** A cloud machine reads the person's preferences and never writes them: its agents can look, not change. */
  readOnly: boolean
}

const PreferencesSchema = z.lazy(() => z.record(z.string(), z.json()))
/** An agent's palette as it may write it: five seeds, or each mode's tokens, a mode left out being the one in effect's. */
const CustomSchema = z.lazy(() => z.union([
  z.object({ name: ThemeNameSchema, seeds: PaletteSeedsSchema }).strict(),
  z.object({ name: ThemeNameSchema, dark: ThemeModeSchema.optional(), light: ThemeModeSchema.optional() }).strict(),
]))

/**
 * `appearance_get` and `appearance_set`: an agent reads and changes the person's palette as Settings does, through the
 * same preference (`appearance`), so the change is live in every window and on every device at once. It's an ordinary
 * edit, stamped as the person's would be, so their next choice in Settings replaces it; it carries the Thread that made
 * it and what it replaced, which the person's Undo puts back. It needs no ask: nothing is lost, and Undo is one click.
 */
export class AppearanceTool {
  readonly #deps: AppearanceToolDeps

  constructor(deps: AppearanceToolDeps) {
    this.#deps = deps
  }

  async get(caller: AgentCaller, input: AppearanceGetInput): Promise<AppearanceResult> {
    const own = caller.kind === "agent" ? this.#deps.conversationOf(caller.session) : undefined
    const values = await this.#values()
    const appearance = readPreference("appearance", values.appearance)
    const saved = readPreference("appearance.saved", values["appearance.saved"]) ?? []
    const current = this.#current(appearance, saved)
    return {
      outcome: "read",
      mode: readPreference("theme", values.theme) ?? "system",
      theme: current.name,
      background: appearanceBackground(appearance),
      sidebar: appearanceSidebar(appearance),
      looks: LOOKS.map((look) => look.name),
      backgrounds: BACKGROUNDS.map((background) => background.id),
      ...(appearance?.by && { setBy: appearance.by.thread === own ? "this Thread" : appearance.by.title || "a Thread" }),
      tokens: tokensOf(current),
      themes: [
        ...BUILT_IN_THEMES.map((theme) => ({ name: theme.name, ...(input.tokens && { tokens: tokensOf(theme) }) })),
        ...saved.map((theme) => ({ name: theme.name, saved: true as const, ...(input.tokens && { tokens: tokensOf(theme) }) })),
      ],
    }
  }

  async set(caller: AgentCaller, input: AppearanceSetInput): Promise<AppearanceResult> {
    const own = caller.kind === "agent" ? this.#deps.conversationOf(caller.session) : undefined
    if (caller.kind === "agent" && !own) return { refused: "no-thread", why: "No conversation here has that Session. Call it from a Thread's mako tools." }
    if (this.#deps.readOnly) return { refused: "unavailable", why: "A cloud Thread reads the person's look but can't change it; they change it in Settings › General, or a Thread on one of their devices can." }
    const values = await this.#values()
    const appearance = readPreference("appearance", values.appearance)
    const saved = readPreference("appearance.saved", values["appearance.saved"]) ?? []
    if (input.theme === undefined && input.custom === undefined && input.background === undefined && input.sidebar === undefined && input.look === undefined) return { refused: "invalid", why: "Name a look, a palette (theme), your own (custom), a background or a sidebar." }
    const look = input.look === undefined ? undefined : lookNamed(input.look)
    if (input.look !== undefined && !look) return { refused: "invalid", why: `There's no look called ${input.look}: ${LOOKS.map((each) => each.name).join(", ")}.` }
    const askedBackground = input.background ?? look?.background
    const background = askedBackground === undefined ? appearance?.background : BACKGROUNDS.find((each) => each.id === askedBackground.trim().toLowerCase())?.id
    if (!background && askedBackground !== undefined) return { refused: "invalid", why: `There's no background called ${askedBackground}: ${BACKGROUNDS.map((each) => each.id).join(", ")}.` }
    const askedSidebar = input.sidebar ?? look?.sidebar
    const sidebar = askedSidebar === undefined ? appearance?.sidebar : SIDEBARS.find((each) => each === askedSidebar.trim().toLowerCase())
    if (!sidebar && askedSidebar !== undefined) return { refused: "invalid", why: `A sidebar is ${SIDEBARS.join(", ")}.` }
    const themeName = input.theme ?? look?.theme
    const chosen = input.custom !== undefined ? this.#custom(input, appearance, saved) : themeName !== undefined ? this.#named(themeName, saved) : this.#current(appearance, saved)
    if ("refused" in chosen) return chosen
    const problems = themeProblems(chosen)
    if (problems.length) return { refused: "contrast", why: `It doesn't read well enough (WCAG AA): ${problems.join("; ")}.` }
    const builtIn = builtInTheme(chosen.name)
    // An agent's change over another agent's keeps what the person last chose, so Undo goes back past both.
    const previous = appearance ? { theme: appearance.theme, ...(appearance.custom && { custom: appearance.custom }), ...(appearance.background && { background: appearance.background }), ...(appearance.sidebar && { sidebar: appearance.sidebar }) } : null
    const title = own ? (this.#deps.titleOf(own) ?? "").slice(0, 120) : ""
    const next: Appearance = {
      theme: chosen.name,
      ...(!builtIn && { custom: chosen }),
      ...(background && { background }),
      ...(sidebar && { sidebar }),
      ...(own && { by: { thread: own, title, previous: appearance?.by ? appearance.by.previous : previous } }),
    }
    try {
      if (input.custom !== undefined && input.save) {
        const kept = [chosen, ...saved.filter((theme) => theme.name.toLowerCase() !== chosen.name.toLowerCase())].slice(0, SAVED_THEMES_MAX)
        await this.#deps.invoke("mako:preference-set", ["appearance.saved", kept])
      }
      await this.#deps.invoke("mako:preference-set", ["appearance", next])
    } catch (error) {
      return { refused: "failed", why: error instanceof Error ? error.message : String(error) }
    }
    return { outcome: "set", theme: chosen.name, background: background ?? appearanceBackground(undefined), sidebar: sidebar ?? appearanceSidebar(undefined), ...(input.custom !== undefined && input.save && { saved: true as const }), next: "Live now in every window the person has open; they can Undo it in one click." }
  }

  async #values(): Promise<Record<string, JsonValue>> {
    return PreferencesSchema.catch({}).parse(await this.#deps.invoke("mako:preferences", []))
  }

  /** The palette in effect, Mako's when none is chosen or the one chosen is gone. */
  #current(appearance: Appearance | undefined, saved: readonly Theme[]): Theme {
    const name = appearanceName(appearance)
    return builtInTheme(name) ?? appearance?.custom ?? saved.find((theme) => theme.name === name) ?? mako()
  }

  #named(name: string | undefined, saved: readonly Theme[]): Theme | Extract<AppearanceResult, { refused: string }> {
    if (!name) return { refused: "invalid", why: "Name a palette (theme) or give your own (custom)." }
    const lower = name.trim().toLowerCase()
    const found = builtInTheme(name) ?? saved.find((theme) => theme.name.toLowerCase() === lower)
    return found ?? { refused: "unknown-theme", why: `There's no palette called ${name}: ${[...BUILT_IN_THEMES, ...saved].map((theme) => theme.name).join(", ")}.` }
  }

  #custom(input: AppearanceSetInput, appearance: Appearance | undefined, saved: readonly Theme[]): Theme | Extract<AppearanceResult, { refused: string }> {
    const parsed = CustomSchema.safeParse(input.custom)
    if (!parsed.success) return { refused: "invalid", why: parsed.error.issues.map((issue) => `${issue.path.join(".") || "custom"}: ${issue.message}`).join("; ") }
    const { name } = parsed.data
    if (builtInTheme(name)) return { refused: "invalid", why: `${name} is a built-in palette's name; call yours something else.` }
    if ("seeds" in parsed.data) return seededTheme(name, parsed.data.seeds)
    const { dark, light } = parsed.data
    if (!dark && !light) return { refused: "invalid", why: "Give five seeds, or at least one mode's tokens, dark or light." }
    const base = this.#current(appearance, saved)
    return { name, dark: dark ?? base.dark, light: light ?? base.light }
  }
}

function mako(): Theme {
  // SAFETY: the built-ins always hold Mako's own.
  return builtInTheme(MAKO_THEME)!
}

function tokensOf(theme: Theme): JsonValue {
  return { dark: theme.dark, light: theme.light }
}

/** `mako:appearance-get` and `mako:appearance-set`. */
export function declareAppearanceMethods(methods: MethodTable, tool: () => AppearanceTool | undefined): void {
  methods.handle("mako:appearance-get", (caller: AgentCaller, input: AppearanceGetInput) => tool()?.get(caller, input) ?? { refused: "unavailable", why: "This host has no appearance to read." })
  methods.handle("mako:appearance-set", (caller: AgentCaller, input: AppearanceSetInput) =>
    caller.kind === "person" && machineCall() ? { refused: "no-thread" as const, why: NOT_THE_PERSON } : tool()?.set(caller, input) ?? { refused: "unavailable", why: "This host has no appearance to change." })
}
