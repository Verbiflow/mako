/**
 * Settings finds one setting, not only its section, checked in Node on the production sections: every row a section
 * lists (`SettingsSection.rows`) has a link of its own (`section#anchor`), and the section draws it where a reveal looks
 * (`findSetting`: its anchor, an id, or a heading of its name), except the rows a section draws only once it has read
 * the host or the account. The palette finds a setting by its name or a word people use for it and opens its link;
 * Settings' own search lands on the section and the first setting the words name as they're typed, and Enter on the
 * first setting found. Appearance's Compact tool calls switch reads and sets `denseTools`. Twenty pages are eleven in four
 * groups, and every id a link, a notice or the palette ever named still opens the page its setting is on now.
 */
import assert from "node:assert/strict"
import { createElement, type ReactElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { TooltipProvider } from "@/components/ui/tooltip"
import { SectionTargetContext } from "@/components/settings/section-title"
import { SETTINGS_SECTIONS } from "@/components/settings/settings-dialog"
import { enterLanding, matchedRows, rowAnchor, rowLink, searchLanding, sectionForLink, sectionMatches, SETTINGS_GROUPS } from "@/components/settings/sections/manifest"
import { ConversationDisplay } from "@/components/settings/conversation-section"
import { settingsItems } from "@/components/palette/settings-items"
import { flatRows, searchPalette } from "@/components/palette/palette-search"
import { NAMED, settingAnchor } from "@/lib/setting-anchor"
import { prefsStore, togglePref } from "@/state/prefs"
import { elements, parseMarkup, query, queryAll, textOf, type MarkupNode } from "./lib/static-markup"

const draw = (element: ReactElement) => parseMarkup(renderToStaticMarkup(createElement(TooltipProvider, null, element)))

/** What `findSetting` would land on in `root`: the row's anchor, an element of that id, or a heading of its name. */
function found(root: MarkupNode, anchor: string, title: string): boolean {
  if (query(root, `[data-setting-row="${anchor}"]`)) return true
  if ([...elements(root)].some((node) => node.attrs.id === anchor)) return true
  const names = new Set([anchor, settingAnchor(title)])
  return queryAll(root, NAMED).some((node) => names.has(settingAnchor(textOf(node))))
}

/**
 * Rows a section draws only with what it reads when it opens, which a render without a host has none of: an account
 * with the cloud, a release to read, the host's log, footprint and services, the disk's readings, an agent signed in,
 * the account's usage.
 * Their links are still checked to be well formed and unique; a window with a host draws them.
 */
const READ_FIRST = new Set([
  "models#fins-in-the-cloud",
  "models#how-fins-are-picked",
  "general#keep-sessions-in-sync",
  "projects#credit-mako-in-commits-and-pull-requests",
  "integrations#what-your-cloud-sees",
  "integrations#computer-use",
  "account#devices",
  "account#trusted-devices",
  "account#read-while-this-computer-sleeps",
  "account#sync",
  "account#agents-in-the-cloud",
  "account#handing-off",
  "account#when-this-mac-sleeps-or-quits",
  "account#shared-links",
  "account#browsers",
  "usage#usage-account",
  "usage#usage-breakdown",
  "maintenance#whats-new",
  "maintenance#how-long-mako-keeps-things",
  "maintenance#free-space-when-the-disk-runs-low",
  "maintenance#thread-scratch",
  "maintenance#rewind-checkpoints",
  "maintenance#worktrees-when-done",
  "maintenance#host-log",
  "maintenance#makos-footprint",
  "maintenance#sync",
  "maintenance#continue-in-the-cloud",
  "maintenance#provider-residency",
])

// Eleven pages in four groups, and every page's old id and every link written to one lands where its setting is now.
{
  assert.deepEqual(SETTINGS_GROUPS, ["Agents", "App", "Work", "Mako"])
  assert.deepEqual(SETTINGS_SECTIONS.map((section) => `${section.group} › ${section.title}`), [
    "Agents › Accounts", "Agents › Models", "Agents › Usage", "Agents › Rules & skills",
    "App › General", "App › Appearance", "App › Shortcuts",
    "Work › Projects & Git", "Work › Integrations",
    "Mako › Devices & sync", "Mako › Maintenance",
  ])
  const lands = (link: string) => sectionForLink(SETTINGS_SECTIONS, link)?.id
  const OLD = {
    agents: "agents", models: "models", fins: "models", memory: "rules", skills: "rules", "native-authoring": "rules", history: "rules", usage: "usage",
    appearance: "appearance", editor: "general", privacy: "general", notifications: "general", transcript: "general", keyboard: "keyboard", appshots: "keyboard",
    projects: "projects", apps: "projects", setup: "projects", git: "projects", commits: "projects", worktrees: "projects",
    integrations: "integrations", mcp: "integrations", simulators: "integrations", "cloud-access": "integrations", plugins: "integrations",
    account: "account", devices: "account", updates: "maintenance", about: "maintenance", storage: "maintenance", diagnostics: "maintenance",
  } as const satisfies Record<string, string>
  for (const [old, now] of Object.entries(OLD)) assert.equal(lands(old), now, `${old} opens ${now}`)
  // Links the app writes, and one to a setting that moved off the page its id names.
  for (const [link, now] of [["git#commit-messages", "projects"], ["transcript#keep-awake", "general"], ["integrations#mcp-servers", "integrations"], ["integrations#browser-use", "integrations"], ["appearance#open-files-with", "general"], ["agents#account-claude", "agents"]] as const)
    assert.equal(lands(link), now, `${link} opens ${now}`)
  console.log(`PASS: eleven pages in four groups; ${Object.keys(OLD).length} old ids and the app's links land where their settings are`)
}

// Every row each section lists: a link of its own, drawn under its anchor or its name.
{
  const links = SETTINGS_SECTIONS.flatMap((section) => (section.rows ?? []).map((row) => ({ section, row, link: rowLink(section, row) })))
  assert.ok(links.length >= 70, `the sections list their settings one by one, received ${links.length}`)
  assert.equal(new Set(links.map((entry) => entry.link)).size, links.length, "no two settings share a link")
  for (const { link } of links) assert.match(link, /^[a-z-]+#[a-z0-9]+(?:-[a-z0-9]+)*$/, `${link} is a section's id and an anchor`)
  for (const link of READ_FIRST) assert.ok(links.some((entry) => entry.link === link), `${link} is still a listed setting`)
  const missing: string[] = []
  const drawnAnyway: string[] = []
  for (const section of SETTINGS_SECTIONS) {
    const component = createElement(section.Component)
    const root = section.id === "maintenance"
      ? draw(createElement(SectionTargetContext, { value: { anchor: "storage" } }, component))
      : draw(component)
    for (const row of section.rows ?? []) {
      const link = rowLink(section, row)
      const drawn = found(root, rowAnchor(row), row.title)
      if (READ_FIRST.has(link)) {
        if (drawn) drawnAnyway.push(link)
      } else if (!drawn) missing.push(`${link} (${row.title})`)
    }
  }
  assert.deepEqual(missing, [], "every listed setting is drawn under its anchor or its name")
  assert.deepEqual(drawnAnyway, [], "a setting drawn without a host leaves READ_FIRST")
  console.log(`PASS: ${links.length - READ_FIRST.size} settings each drawn where their link lands (${READ_FIRST.size} only once their section has read the host or the account)`)
}

// The palette: a setting by its name, or a word people use for it, at its own link under its section.
{
  const items = settingsItems(SETTINGS_SECTIONS)
  const top = (text: string) => flatRows(searchPalette({ items, query: text, category: "all", now: Date.UTC(2026, 11, 8) }))[0]?.item
  assert.equal(top("show reasoning")?.id, "settings:appearance#show-reasoning")
  assert.equal(top("show reasoning")?.meta, "Settings › Appearance", "the palette says where it is")
  assert.equal(top("rewind checkpoint")?.id, "settings:maintenance#rewind-checkpoints", "a setting low in a long section, by a word people use")
  assert.equal(top("rewind checkpoint")?.meta, "Settings › Maintenance")
  const asked: unknown[] = []
  const window = new EventTarget()
  window.addEventListener("mako:settings", (event) => asked.push(event instanceof CustomEvent ? event.detail : undefined))
  Object.assign(globalThis, { window })
  try {
    top("show reasoning")!.run("show reasoning")
    top("rewind checkpoint")!.run("rewind checkpoint")
  } finally {
    Reflect.deleteProperty(globalThis, "window")
  }
  assert.deepEqual(asked, ["appearance#show-reasoning", "maintenance#rewind-checkpoints"], "Enter opens Settings at the setting's link")
  console.log("PASS: the palette finds 'show reasoning' under Appearance and 'rewind checkpoint' under Maintenance, each opening its own link")
}

// Settings' own search: the section and the setting it lands on as the words are typed, and Enter.
{
  const harnesses: { provider: string; displayName: string }[] = []
  const landing = (activeId: string, term: string) => {
    const found = searchLanding(SETTINGS_SECTIONS, activeId, term, harnesses)
    return found && `${found.section.id}#${found.row ? rowAnchor(found.row) : ""}`
  }
  assert.equal(landing("agents", "lid"), "general#keep-awake", "'lid' opens General at the Mac-awake choice")
  for (const query of ["offline reading", "read while this computer sleeps", "server copies"])
    assert.equal(landing("general", query), "account#read-while-this-computer-sleeps", "both names keep the original deep link")
  assert.equal(landing("general", "lid"), "general#keep-awake", "and stays there as it's typed")
  assert.equal(landing("general", "badge"), "general#count-on-the-app-icon", "'badge' lands on the app icon's count")
  assert.equal(landing("general", "rewind"), "maintenance#rewind-checkpoints", "a word for a setting on another page opens that page")
  assert.equal(landing("agents", ""), undefined, "an empty search goes nowhere")
  assert.equal(landing("agents", "zzzz-no-such-setting"), undefined, "nor one nothing answers")
  const general = SETTINGS_SECTIONS.find((section) => section.id === "general")!
  assert.ok(matchedRows(general, "lid").some((row) => rowLink(general, row) === "general#keep-awake"), "the nav lists the Mac-awake choice under General")
  const shown = (term: string) => SETTINGS_SECTIONS.filter((section) => sectionMatches(section, term, harnesses))
  const enter = (activeId: string, term: string) => {
    const found = enterLanding(shown(term), activeId, term)
    return found && `${found.section.id}#${found.row ? rowAnchor(found.row) : ""}`
  }
  assert.equal(enter("general", "lid"), "general#keep-awake", "Enter lights the Mac-awake choice again")
  assert.equal(enter("agents", "badge"), "general#count-on-the-app-icon", "Enter goes to the first setting found")
  console.log("PASS: Settings' search lands 'lid' on General's Mac-awake choice and 'badge' on the app icon count, Enter again")
}

// Compact tool calls: its switch shows `denseTools`, off by default, and its toggle sets it on and off again.
{
  const compact = () => query(draw(createElement(ConversationDisplay)), `[aria-label="Compact tool calls"]`)
  assert.equal(prefsStore.get().denseTools, false, "denseTools starts off")
  assert.equal(compact()?.attrs.role, "switch")
  assert.equal(compact()?.attrs["aria-checked"], "false", "Compact tool calls is off by default")
  togglePref("denseTools")
  assert.equal(prefsStore.get().denseTools, true, "the toggle turns denseTools on")
  assert.equal(compact()?.attrs["aria-checked"], "true", "and the switch shows it on")
  togglePref("denseTools")
  assert.equal(prefsStore.get().denseTools, false, "and off again")
  assert.equal(compact()?.attrs["aria-checked"], "false")
  console.log("PASS: Compact tool calls' switch shows denseTools, on and off again")
}
