import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { z } from "zod"
import { hostCallSchema } from "@mako/host/contracts/host-call-inputs"
import { PLACES } from "@mako/host/contracts/places"
import { NATURAL_THEMES } from "@mako/host/contracts/natural-palettes"
import { ART_STYLES, artStyle, appearanceBackground, appearanceSidebar, appearanceTheme, BACKGROUNDS, GLASS, glassHolds, LOOKS, sidebarWorn, BUILT_IN_THEMES, builtInTheme, MAKO_THEME, PALETTE_SEEDS, SavedThemesSchema, seededTheme, ThemeSchema, themeCss, themeProblems, type Theme } from "@mako/host/contracts/appearance"
import { isPreferenceName, PREFERENCE_SCHEMAS, readPreference, type PreferenceValues } from "@mako/host/contracts/preferences"
import type { JsonValue } from "@mako/host/contracts/json"
import { PREFERENCE_VALUE_BYTES } from "@mako/protocol/preferences"
import { AppearanceTool, declareAppearanceMethods } from "@mako/host/conversations/appearance-tool"
import { PreferenceStore } from "@mako/host/harnesses/preferences"
import { APPEARANCE_SET_TOOL, THREAD_TOOLS } from "@mako/host/contracts/thread-tools"
import { PAGE_THEME_SCRIPT, PAGE_THEME_TOKENS } from "@mako/host/contracts/page-frame"
import { fitPage } from "@mako/host/base/file-policy"

/**
 * Mako's look as data (`contracts/appearance.ts`): a theme's tokens validated and checked for contrast, Mako's own
 * palette written as `index.css` has it and put on the page as nothing, and an agent's `appearance_set` landing in the
 * person's `appearance` preference, which every window hears, with the Thread that made it and what Undo puts back.
 */

const roots: string[] = []
test.after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

const abyss = builtInTheme("Abyss")!
const mako = builtInTheme(MAKO_THEME)!

test("Mako's palette is index.css's tokens, and wearing it writes nothing", () => {
  const css = readFileSync(new URL("../src/index.css", import.meta.url), "utf8")
  const block = (selector: RegExp) => {
    const start = css.search(selector)
    return css.slice(start, css.indexOf("\n}", start))
  }
  const root = block(/^:root \{\n  color-scheme: dark;/m)
  const light = block(/^\.light \{/m)
  const token = (text: string, name: string) => new RegExp(`\\n  --${name}: ([^;]+);`).exec(text)?.[1]
  const names = [["background", "shell"], ["surface", "surface"], ["raised", "raised"], ["popover", "popover"], ["text", "foreground"], ["muted", "muted-foreground"], ["faint", "faint"], ["accent", "sea"]] as const
  for (const [mode, text] of [["dark", root], ["light", light]] as const) {
    for (const [field, name] of names) assert.equal(mako[mode][field], token(text, name), `${mode} ${field} is index.css's --${name}`)
  }
  // Mako's own palette sets no tokens: with solid chrome its look writes nothing, and glass is the one chrome rule.
  assert.equal(themeCss(appearanceTheme({ theme: MAKO_THEME }), "solid"), "", "chosen, Mako's own is no stylesheet")
  assert.equal(themeCss(appearanceTheme(undefined), "solid"), "", "nor is none chosen")
  assert.equal(themeCss(appearanceTheme({ theme: "mako" }), "solid"), "", "by any case")
  assert.doesNotMatch(themeCss(appearanceTheme({ theme: MAKO_THEME }), "glass"), /--/, "and with glass, still no token")
})

test("every built-in reads at WCAG AA in both modes, and its stylesheet sets the tokens for each", () => {
  for (const theme of BUILT_IN_THEMES) {
    assert.ok(ThemeSchema.safeParse(theme).success, `${theme.name} is a theme`)
    assert.deepEqual(themeProblems(theme), [], `${theme.name} reads`)
  }
  assert.deepEqual(BUILT_IN_THEMES.map((theme) => theme.name), ["Mako", "True Black", "Chicago", "San Francisco", "San Jose", "Fort Wayne", "Muharraq", "Jeddah", "Indianapolis", "Brooklyn", "Manhattan", "Staten Island", "Abyss", "Kelp", "Driftwood", "Ink", "Dusk", "Coral", "Lagoon", "Iris", "Honey", "Fern", "Orchid"])
  const css = themeCss(abyss)
  assert.match(css, /^:root:not\(\.light\)\{--shell:oklch\(0\.175 0\.018 250\);--surface:oklch\(0\.222 0\.0126 250\);/)
  assert.match(css, /:root\.light\{--shell:oklch\(0\.938 0\.004 250\);--surface:oklch\(0\.992 0\.0024 250\);/)
  assert.ok(!/--positive|--negative|--caution|--attention|--syntax|--terminal|--added|--removed/.test(BUILT_IN_THEMES.map((theme) => themeCss(theme)).join("")), "status, syntax, ANSI and diff hues are no palette's")
  // The proposal's table, seed for seed: each palette's dark and light shell, surface, text and sea.
  const table = {
    Abyss: "oklch(0.175 0.018 250) oklch(0.222 0.0126 250) oklch(0.93 0.0198 260) oklch(0.74 0.085 222) oklch(0.938 0.004 250) oklch(0.992 0.0024 250) oklch(0.205 0.0056 250) oklch(0.5 0.0952 222)",
    Kelp: "oklch(0.175 0.01 165) oklch(0.222 0.007 165) oklch(0.93 0.011 175) oklch(0.74 0.07 192) oklch(0.938 0.004 165) oklch(0.992 0.0024 165) oklch(0.205 0.0056 165) oklch(0.5 0.0784 192)",
    Driftwood: "oklch(0.175 0.016 70) oklch(0.222 0.0112 70) oklch(0.93 0.0176 80) oklch(0.74 0.07 245) oklch(0.938 0.01 70) oklch(0.992 0.006 70) oklch(0.205 0.014 70) oklch(0.5 0.0784 245)",
    Ink: "oklch(0.175 0 0) oklch(0.222 0 0) oklch(0.93 0 10) oklch(0.74 0.08 245) oklch(0.938 0 0) oklch(0.992 0 0) oklch(0.205 0 0) oklch(0.5 0.0896 245)",
    Dusk: "oklch(0.175 0.016 300) oklch(0.222 0.0112 300) oklch(0.93 0.0176 310) oklch(0.74 0.07 232) oklch(0.938 0.004 300) oklch(0.992 0.0024 300) oklch(0.205 0.0056 300) oklch(0.5 0.0784 232)",
  } satisfies Partial<Record<keyof typeof PALETTE_SEEDS, string>>
  for (const [name, seeds] of [["Abyss", PALETTE_SEEDS.Abyss], ["Kelp", PALETTE_SEEDS.Kelp], ["Driftwood", PALETTE_SEEDS.Driftwood], ["Ink", PALETTE_SEEDS.Ink], ["Dusk", PALETTE_SEEDS.Dusk]] as const) {
    const { dark, light } = seededTheme(name, seeds)
    assert.equal([dark.background, dark.surface, dark.text, dark.accent, light.background, light.surface, light.text, light.accent].join(" "), table[name], name)
  }
})

test("a theme takes colours only, and its sizes fit the account", () => {
  const mode = { background: "#111111", surface: "#1a1a1a", text: "#eeeeee", accent: "#7fb0e0" }
  const parsed = (color: string) => ThemeSchema.safeParse({ name: "Mine", dark: { ...mode, accent: color }, light: mode }).success
  assert.ok(parsed("oklch(0.74 0.08 245)") && parsed("#abc") && parsed("oklch(74% 0.08 245)"))
  for (const bad of ["red", "#12345", "oklch(0.7 0.1 200) ; } body{display:none", "url(https://example.com/x)", "var(--sea)", "rgb(1 2 3)", "oklch(0.7 0.1 200 / 50%)"]) assert.ok(!parsed(bad), `${bad} is refused`)
  assert.ok(!ThemeSchema.safeParse({ name: "a}b", dark: mode, light: mode }).success, "a name is words")
  assert.ok(!ThemeSchema.safeParse({ name: "Mine", dark: { ...mode, extra: "#fff" }, light: mode }).success, "a token the schema doesn't name is refused")
  const roomy = { name: "A long palette name of forty characters", dark: { ...mako.dark, border: mako.dark.text }, light: { ...mako.light, border: mako.light.text } }
  const saved = Array.from({ length: 8 }, () => roomy)
  assert.ok(SavedThemesSchema.safeParse(saved).success)
  assert.ok(Buffer.byteLength(JSON.stringify(saved)) <= PREFERENCE_VALUE_BYTES, "eight saved palettes fit one preference")
  const appearance = { theme: roomy.name, custom: roomy, background: "aurora", by: { thread: "t".repeat(256), title: "x".repeat(120), previous: { theme: roomy.name, custom: roomy, background: "swell" } } }
  assert.ok(readPreference("appearance", appearance), "the largest choice is a value")
  assert.ok(Buffer.byteLength(JSON.stringify(appearance)) <= PREFERENCE_VALUE_BYTES, "and fits one preference")
  assert.ok("appearance" in PREFERENCE_SCHEMAS && "appearance.saved" in PREFERENCE_SCHEMAS)
  assert.equal(appearanceBackground(undefined), "engraving", "today's engraving is the default")
  assert.equal(appearanceBackground({ background: "a later build's" }), "engraving", "and what for one this build doesn't know")
  assert.equal(readPreference("appearance", { theme: "Ink", background: "nope" }), undefined, "a background is one of the set")
  assert.deepEqual(BACKGROUNDS.map((background) => background.id), ["engraving", "moonlit", "tide", "still", "aurora", "swell", "golden-gate", "fjord", "isles"])
})

test("landscapes are still, fit the picker budget and leave saved backgrounds alone", () => {
  for (const [theme, background, before] of [["Coral", "golden-gate", "swell"], ["Fern", "fjord", "still"], ["Orchid", "isles", "moonlit"]] as const) {
    assert.equal(LOOKS.find((look) => look.theme === theme)?.background, background)
    assert.equal(BACKGROUNDS.find((each) => each.id === background)?.moves, false)
    for (const id of [before, background]) assert.equal(readPreference("appearance", { theme, background: id })?.background, id)
    for (const [suffix, budget] of [["", 320], ["-small", 8]] as const) {
      const file = readFileSync(new URL(`../public/artwork/${background}${suffix}.webp`, import.meta.url))
      assert.equal(file.toString("ascii", 8, 12), "WEBP")
      assert.ok(file.length <= budget * 1024)
    }
  }
})

test("contrast: text that doesn't read, an accent lost on its ground, or a mode the wrong way round is refused", () => {
  const low: Theme = { ...abyss, dark: { ...abyss.dark, text: "oklch(0.4 0.01 240)" } }
  assert.ok(themeProblems(low).some((problem) => /^dark: text on background is \d\.\d\d:1, under 4.5:1$/.test(problem)), themeProblems(low).join("\n"))
  const accent: Theme = { ...abyss, light: { ...abyss.light, accent: "oklch(0.9 0.05 230)" } }
  assert.deepEqual(themeProblems(accent).filter((problem) => problem.includes("accent")).length, 1)
  const inverted: Theme = { ...abyss, dark: abyss.light }
  assert.ok(themeProblems(inverted).includes("dark: a dark mode's text is lighter than its background"))
  // A token left out is worked out from text and surface, and checked as worked out.
  const sparse: Theme = { name: "Sparse", dark: { background: "#101418", surface: "#161b21", text: "#e8ecf0", accent: "#7fb5e8" }, light: { background: "#eef1f4", surface: "#fbfcfd", text: "#1a1f24", accent: "#2f6aa3" } }
  assert.deepEqual(themeProblems(sparse), [])
  assert.match(themeCss(sparse), /--raised:color-mix\(in oklab, var\(--foreground\) 6%, var\(--surface\)\)/)
})

/** An appearance call's answer, as a door relays it. */
const AnswerSchema = z.looseObject({
  outcome: z.string().optional(),
  refused: z.string().optional(),
  why: z.string().optional(),
  theme: z.string().optional(),
  saved: z.boolean().optional(),
  themes: z.array(z.looseObject({ name: z.string(), saved: z.boolean().optional() })).optional(),
})
const HostAnswerSchema = z.json().optional()
const ArgumentsSchema = z.array(z.json())

/**
 * A host's preferences and the appearance tool over them, as composition makes them: the tool reads and sets the
 * preference through the calls Settings makes (`mako:preferences`, `mako:preference-set`, each checked as the socket
 * checks it), and every window hears what the store announces.
 */
function host() {
  const root = mkdtempSync(join(tmpdir(), "mako-appearance-"))
  roots.push(root)
  const announced: PreferenceValues[] = []
  const store = new PreferenceStore({ file: join(root, "preferences.json"), announce: (values) => announced.push(values) })
  const invoke = async (channel: string, args: JsonValue[]): Promise<JsonValue | undefined> => {
    if (channel === "mako:preferences") return HostAnswerSchema.parse(store.values())
    const [name, value] = hostCallSchema("mako:preference-set").parse(args)
    if (!isPreferenceName(name)) throw new Error(`No preference ${name}`)
    const parsed = value === null ? null : readPreference(name, value)
    if (parsed === undefined) throw new Error(`That isn't a value ${name} takes`)
    return HostAnswerSchema.parse(await store.set(name, parsed))
  }
  const tool = new AppearanceTool({
    conversationOf: (session) => (session === "s-agent" ? "c-1" : undefined),
    titleOf: (id) => (id === "c-1" ? "Make it calmer" : undefined),
    invoke: (channel, args) => invoke(channel, ArgumentsSchema.parse(args)),
  })
  const call = async (input: Record<string, JsonValue>, session = "s-agent") => {
    const caller = { kind: "agent" as const, session }
    return AnswerSchema.parse(await tool.set(caller, hostCallSchema("mako:appearance-set").parse([caller, input])[1]))
  }
  return { store, announced, call }
}

test("a new built-in cannot displace an older custom palette when the background changes", async () => {
  const { store, call } = host()
  const custom = { ...abyss, name: "Coral" }
  await store.set("appearance", { theme: custom.name, custom })
  assert.deepEqual(appearanceTheme(store.value("appearance")), custom)
  await call({ background: "still", clientKey: "background" })
  assert.deepEqual(store.value("appearance")?.custom, custom)
  await call({ look: "Coral", clientKey: "look" })
  assert.deepEqual(appearanceTheme(store.value("appearance")), builtInTheme("Coral"))
})

test("the host exposes one appearance channel for reads and changes", () => {
  const channels: string[] = []
  declareAppearanceMethods({ handle: (channel) => void channels.push(channel) }, () => undefined)
  assert.deepEqual(channels, [APPEARANCE_SET_TOOL.channel])
})

test("an agent's appearance_set is the person's appearance preference, heard by every window, and Undo puts back what was", async () => {
  const { store, announced, call } = host()
  const read = await call({})
  assert.equal(read.outcome, "read")
  assert.equal(read.theme, MAKO_THEME)
  assert.deepEqual(read.themes?.map((theme) => theme.name), BUILT_IN_THEMES.map((theme) => theme.name))

  const set = await call({ theme: "abyss", clientKey: "k1" })
  assert.equal(set.outcome, "set")
  assert.deepEqual(store.value("appearance"), { theme: "Abyss", by: { thread: "c-1", title: "Make it calmer", previous: null } })
  assert.deepEqual(announced.at(-1)?.appearance, store.value("appearance"), "every window hears it at once")

  // Its own palette, kept by name, over its first change: Undo still goes back to before both.
  const custom = { name: "Harbour", dark: { background: "#101418", surface: "#161b21", text: "#e8ecf0", accent: "#7fb5e8" } }
  const made = await call({ custom, save: true, clientKey: "k2" })
  assert.equal(made.outcome, "set")
  assert.equal(made.saved, true)
  const appearance = store.value("appearance")!
  assert.equal(appearance.theme, "Harbour")
  assert.deepEqual(appearance.custom?.light, abyss.light, "a mode it leaves out is the palette in effect's")
  assert.equal(appearance.by?.previous, null, "Undo goes back past both of the agent's changes")
  assert.deepEqual(store.value("appearance.saved")?.map((theme) => theme.name), ["Harbour"])
  assert.deepEqual((await call({})).themes?.at(-1), { name: "Harbour", saved: true })
  assert.equal((await call({ theme: "harbour", clientKey: "k3" })).outcome, "set", "a saved palette is chosen by name")

  // A background alone keeps the palette; seeds make a palette of their own.
  assert.equal((await call({ background: "aurora", clientKey: "k5" })).outcome, "set")
  assert.equal(store.value("appearance")?.theme, "Harbour")
  assert.equal(store.value("appearance")?.background, "aurora")
  assert.equal((await call({ background: "lava", clientKey: "k6" })).refused, "invalid")
  const seeded = await call({ custom: { name: "Reef", seeds: { neutralHue: 200, neutralChroma: 0.012, neutralChromaLight: 0.004, accentHue: 180, accentChroma: 0.08 } }, clientKey: "k7" })
  assert.equal(seeded.outcome, "set")
  assert.equal(store.value("appearance")?.custom?.dark.background, "oklch(0.175 0.012 200)")
  assert.equal(store.value("appearance")?.background, "aurora", "a palette change keeps the background")

  // A whole look by name: its palette, background and sidebar together.
  assert.equal((await call({ look: "dusk", clientKey: "k8" })).outcome, "set")
  assert.deepEqual([store.value("appearance")?.theme, store.value("appearance")?.background, store.value("appearance")?.sidebar], ["Dusk", "aurora", "glass"])
  assert.equal((await call({ sidebar: "frosted", clientKey: "k9" })).refused, "invalid")
  assert.equal((await call({ sidebar: "tinted", clientKey: "k10" })).refused, "invalid", "tinted is retired: glass or solid")
  assert.equal((await call({ sidebar: "solid", clientKey: "k11" })).outcome, "set")
  assert.equal(store.value("appearance")?.sidebar, "solid")

  // The person's own choice in Settings: an ordinary later edit, naming no Thread, which the agent's next change replaces as its "before".
  await store.set("appearance", { theme: MAKO_THEME })
  await call({ theme: "Abyss", clientKey: "k4" })
  assert.deepEqual(store.value("appearance")?.by?.previous, { theme: MAKO_THEME })
})

test("appearance_set naming nothing to change reads the look", async () => {
  const { store, call } = host()
  const read = await call({ tokens: true })
  assert.equal(read.outcome, "read")
  assert.ok(read.themes?.length && read.themes.every((theme) => theme["tokens"]))
  assert.equal((await call({})).outcome, "read")
  assert.equal((await call({}, "s-stranger")).refused, "no-thread")
  assert.equal((await call({ save: true })).refused, "invalid", "save without a palette of its own asks for one")
  assert.equal(store.value("appearance"), undefined, "a read changes nothing")
})

test("appearance_set refuses what it can't wear", async () => {
  const { store, call } = host()
  const unreadable = await call({ custom: { name: "Murk", dark: { background: "#111111", surface: "#161616", text: "#333333", accent: "#444444" } }, clientKey: "k" })
  assert.equal(unreadable.refused, "contrast")
  assert.match(String(unreadable.why), /dark: text on background is .*under 4\.5:1/)
  assert.equal((await call({ custom: { name: "Evil", dark: { background: "url(x)", surface: "#000", text: "#fff", accent: "#fff" } }, clientKey: "k" })).refused, "invalid")
  assert.equal((await call({ custom: { name: "Abyss", dark: abyss.dark }, clientKey: "k" })).refused, "invalid", "a built-in's name is its own")
  assert.equal((await call({ theme: "Nope", clientKey: "k" })).refused, "unknown-theme")
  assert.equal((await call({ theme: "Abyss", clientKey: "k" }, "s-stranger")).refused, "no-thread")
  assert.equal(store.value("appearance"), undefined, "nothing was changed")
})

test("a theme sets palette, background and glass chrome together; solid Mako's own is still no stylesheet", () => {
  assert.equal(LOOKS[0].name, MAKO_THEME, "Mako's own theme comes first")
  assert.deepEqual([LOOKS[0].background, LOOKS[0].sidebar], ["engraving", "glass"], "today's engraving, the chrome glass")
  for (const look of LOOKS) {
    assert.ok(builtInTheme(look.theme), `${look.name} names a built-in palette`)
    assert.ok(BACKGROUNDS.some((background) => background.id === look.background), `${look.name} names a background`)
    assert.equal(look.sidebar, "glass", `${look.name} shows its background through the chrome`)
  }
  assert.equal(themeCss(undefined, "solid"), "", "Mako's palette with solid chrome writes nothing")
  assert.equal(themeCss(undefined, "glass"), "[data-chrome]{background-color:transparent}", "glass is one rule: the chrome's planes clear")
  assert.match(themeCss(abyss, "glass"), /--accent:var\(--raised\)\}\[data-chrome\]\{background-color:transparent\}$/, "after a palette's tokens")
  assert.doesNotMatch(themeCss(abyss, "solid"), /data-chrome/)

  // The retired `tinted`, still written by an older build, parses and reads as glass; anything else unknown reads as glass too.
  assert.equal(readPreference("appearance", { theme: "Kelp", sidebar: "tinted" })?.sidebar, "tinted", "an older build's value still parses")
  assert.equal(appearanceSidebar({ sidebar: "tinted" }), "glass", "and is worn as glass, which its chooser was after")
  assert.equal(appearanceSidebar({ sidebar: "frosted" }), "glass")
  assert.equal(appearanceSidebar({ sidebar: "solid" }), "solid")
  assert.equal(appearanceSidebar(undefined), "glass", "glass by default")

  assert.equal(sidebarWorn("glass", false), "solid", "glass that can't hold is worn solid")
  assert.equal(sidebarWorn("glass", true), "glass")
  for (const theme of BUILT_IN_THEMES) assert.ok(glassHolds(theme), `${theme.name}'s chrome text reads on glass at its worst, dark and light`)
  const faint: Theme = { ...abyss, light: { ...abyss.light, faint: "oklch(0.64 0.004 250)" } }
  assert.equal(themeProblems(faint).length, 0, "a palette that reads on its own planes")
  assert.equal(glassHolds(faint), false, "but whose faint text wouldn't on light glass is worn solid")
})

test("the contrast check covers the inks and surfaces the window paints", () => {
  const css = readFileSync(new URL("../src/index.css", import.meta.url), "utf8")
  for (const mode of [GLASS.light, GLASS.dark]) {
    assert.ok(css.includes(`--glass-ink: color-mix(in oklab, var(--foreground) ${mode.ink * 100}%, var(--shell))`))
    assert.ok(css.includes(`--glass-sea: oklch(from var(--sea) ${mode.lightness} ${GLASS.sea} h)`))
    assert.ok(css.includes(`--glass-land: oklch(from var(--shell) ${mode.lightness} ${GLASS.land} h)`))
  }
  assert.ok(css.includes(`--glass-faint: color-mix(in oklab, var(--foreground) ${GLASS.light.faintBoost * 100}%, var(--faint))`))
  assert.ok(css.includes(`--rail-current: color-mix(in oklab, var(--sea) ${GLASS.selected * 100}%, var(--surface))`))
  assert.ok(css.includes(`color-mix(in oklab, var(--surface) ${GLASS.reading * 100}%, transparent)`))
})

test("a page an agent shows wears the theme's tokens, first in its head, and its tool names them", () => {
  const served = fitPage(Buffer.from("<!doctype html><html><head><style>body{color:red}</style></head><body></body></html>")).toString()
  assert.ok(served.indexOf(PAGE_THEME_SCRIPT) > 0 && served.indexOf(PAGE_THEME_SCRIPT) < served.indexOf("<style>body"), "before the page's own styles, which override it")
  for (const name of ["bg", "surface", "text", "muted", "border", "accent", "font", "mono"]) assert.ok(`--mako-${name}` in PAGE_THEME_TOKENS, `--mako-${name} is one a page reads`)
})

test("the tools are the in-Thread mako server's, and say little", () => {
  assert.ok(THREAD_TOOLS.includes(APPEARANCE_SET_TOOL))
  assert.equal(APPEARANCE_SET_TOOL.mcp.annotations.readOnlyHint, false)
})

test("the collection keeps past choices, including an explicit background and a custom name", () => {
  assert.equal(artStyle(undefined), undefined)
  assert.equal(artStyle({ theme: "Mako", style: "cinematic" }), "cinematic")
  assert.equal(artStyle({ theme: "Abyss", background: "tide", style: "painted" }), undefined)
  assert.equal(artStyle({ theme: "Chicago", custom: { ...mako, name: "Chicago" } }), undefined)
  for (const place of PLACES) assert.equal(artStyle({ theme: place.name }), "cinematic")
  for (const theme of NATURAL_THEMES) {
    assert.deepEqual(themeProblems(theme), [], theme.name)
    assert.ok(glassHolds(theme), theme.name)
    assert.equal(appearanceTheme({ theme: theme.name, style: "woodblock" }), theme)
  }
  assert.equal(readPreference("appearance", { theme: "Chicago", style: "nope" }), undefined)
  assert.equal(readPreference("appearance", { theme: "Chicago", motion: "on" }), undefined)
})

test("an agent's change keeps motion off and Undo restores the whole painting", async () => {
  const { store, call } = host()
  const choice = { theme: "Chicago", style: "painted", motion: false, sidebar: "solid" } as const
  await store.set("appearance", choice)
  await call({ theme: "Manhattan", clientKey: "hudson" })
  const next = store.value("appearance")
  assert.deepEqual(next?.by?.previous, choice)
  assert.equal(next?.style, "painted")
  assert.equal(next?.motion, false)
  assert.equal(next?.sidebar, "solid")
})

test("each place ships three day and night pairs with a small picker image", () => {
  const originals: Buffer[] = []
  for (const { id } of PLACES) {
    for (const style of ART_STYLES) {
      for (const mode of ["light", "dark"]) {
        const name = `${id}/${style}-${mode}`
        const image = (suffix: string) => readFileSync(new URL(`../public/artwork/places/${name}${suffix}.webp`, import.meta.url))
        const full = image("")
        const small = image("-small")
        for (const buffer of [full, small]) assert.equal(buffer.toString("ascii", 8, 12), "WEBP", name)
        assert.ok(small.length < full.length && small.length < 48 * 1024, name)
        assert.ok(!originals.some((prior) => prior.equals(full)), name)
        originals.push(full)
      }
    }
  }
  assert.equal(originals.length, 60)
})
