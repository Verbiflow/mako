/**
 * Settings finds one setting, not only its section, checked in Node on the production sections: every row a section
 * lists (`SettingsSection.rows`) has a link of its own (`section#anchor`), and the section draws it where a reveal looks
 * (`findSetting`: its anchor, an id, or a heading of its name), except the rows a section draws only once it has read
 * the host or the account. The palette finds a setting by its name or a word people use for it and opens its link;
 * Settings filters as you type and opens the best match on Enter. Appearance's Compact tool calls switch reads and sets `denseTools`. Pages are arranged in four
 * groups, and every id a link, a notice or the palette ever named still opens the page its setting is on now.
 */
import assert from "node:assert/strict"
import { createElement, type ReactElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { TooltipProvider } from "@/components/ui/tooltip"
import { SETTINGS_SECTIONS } from "@/components/settings/settings-dialog"
import { settingsResults, matchedRows, rowAnchor, rowLink, sectionForLink, SETTINGS_GROUPS } from "@/components/settings/sections/manifest"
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
  "mcp#agents-may-add-servers",
  "rules#your-rules",
  "rules#your-instruction-files-in-the-cloud",
  "models#fins-in-the-cloud",
  "models#how-fins-are-picked",
  "general#keep-sessions-in-sync",
  "git#credit-mako-in-commits-and-pull-requests",
  "integrations#what-your-cloud-sees",
  "integrations#computer-use",
  "account#devices",
  "account#trusted-devices",
  "account#read-while-this-computer-sleeps",
  "account#sync",
  "account#agent-sign-ins",
  "account#handing-off",
  "account#when-this-mac-sleeps-or-quits",
  "account#shared-links",
  "account#browsers",
  "usage#usage-account",
  "usage#usage-breakdown",
  "maintenance#whats-new",
  "storage#quiet-period-on-this-device",
  "storage#how-long-mako-keeps-things",
  "storage#free-space-when-the-disk-runs-low",
  "storage#thread-scratch",
  "storage#rewind-checkpoints",
  "storage#worktrees-when-done",
  "maintenance#host-log",
  "maintenance#makos-footprint",
  "maintenance#sync",
  "maintenance#continue-in-the-cloud",
  "maintenance#provider-residency",
])

// Settings pages in four groups, and every page's old id and every link written to one lands where its setting is now.
{
  assert.deepEqual(SETTINGS_GROUPS, ["Agents", "App", "Work", "Mako"])
  assert.deepEqual(SETTINGS_SECTIONS.map((section) => `${section.group} › ${section.title}`), [
    "Agents › Accounts", "Agents › Models", "Agents › Usage", "Agents › Rules & memory", "Agents › Skills & hooks", "Agents › Tools & MCP",
    "App › General", "App › Appearance", "App › Shortcuts",
    "Work › Projects", "Work › Git", "Work › Integrations",
    "Mako › Devices & sync", "Mako › Storage", "Mako › Maintenance",
  ])
  const ids = SETTINGS_SECTIONS.flatMap((entry) => [entry.id, ...(entry.aliases ?? [])])
  assert.equal(new Set(ids).size, ids.length, "each id or alias belongs to one page")
  const lands = (link: string) => sectionForLink(SETTINGS_SECTIONS, link)?.id
  const OLD = {
    agents: "agents", models: "models", fins: "models", memory: "rules", skills: "skills", "native-authoring": "skills", history: "skills", usage: "usage",
    appearance: "appearance", editor: "general", privacy: "general", notifications: "general", transcript: "general", keyboard: "keyboard", appshots: "keyboard",
    projects: "projects", apps: "projects", setup: "projects", git: "git", commits: "git", worktrees: "git",
    integrations: "integrations", mcp: "mcp", simulators: "integrations", "cloud-access": "integrations", plugins: "integrations",
    account: "account", devices: "account", updates: "maintenance", about: "maintenance", storage: "storage", diagnostics: "maintenance",
  } as const satisfies Record<string, string>
  for (const [old, now] of Object.entries(OLD)) assert.equal(lands(old), now, `${old} opens ${now}`)
  // Links the app writes, and one to a setting that moved off the page its id names.
  for (const [link, now] of [["git#commit-messages", "git"], ["projects#git", "git"], ["rules#skills-and-hooks", "skills"], ["rules#earlier-versions", "skills"], ["maintenance#storage", "storage"], ["maintenance#thread-scratch", "storage"], ["transcript#keep-awake", "general"], ["integrations#mcp-servers", "mcp"], ["integrations#browser-use", "integrations"], ["appearance#open-files-with", "general"], ["agents#account-claude", "agents"]] as const)
    assert.equal(lands(link), now, `${link} opens ${now}`)
  console.log(`PASS: settings pages in four groups; ${Object.keys(OLD).length} old ids and the app's links land where their settings are`)
}

// Every row each section lists: a link of its own, drawn under its anchor or its name.
{
  const links = SETTINGS_SECTIONS.flatMap((section) => (section.rows ?? []).map((row) => ({ section, row, link: rowLink(section, row) })))
  assert.ok(links.length >= 94, `the sections list their settings one by one, received ${links.length}`)
  assert.equal(new Set(links.map((entry) => entry.link)).size, links.length, "no two settings share a link")
  for (const { link } of links) assert.match(link, /^[a-z-]+#[a-z0-9]+(?:-[a-z0-9]+)*$/, `${link} is a section's id and an anchor`)
  for (const link of READ_FIRST) assert.ok(links.some((entry) => entry.link === link), `${link} is still a listed setting`)
  const missing: string[] = []
  const drawnAnyway: string[] = []
  for (const section of SETTINGS_SECTIONS) {
    const component = createElement(section.Component)
    const root = draw(component)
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
  assert.equal(top("rewind checkpoint")?.id, "settings:storage#rewind-checkpoints", "a setting low in a long section, by a word people use")
  assert.equal(top("rewind checkpoint")?.meta, "Settings › Storage")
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
  assert.deepEqual(asked, ["appearance#show-reasoning", "storage#rewind-checkpoints"], "Enter opens Settings at the setting's link")
  console.log("PASS: the palette finds 'show reasoning' under Appearance and 'rewind checkpoint' under Storage, each opening its own link")
}

// Settings opens a named page or a matching control when Enter commits a search.
{
  const harnesses: { provider: string; displayName: string }[] = []
  const landing = (activeId: string, term: string) => {
    const found = settingsResults(SETTINGS_SECTIONS, activeId, term, harnesses)[0]
    return found && `${found.section.id}#${found.row ? rowAnchor(found.row) : ""}`
  }
  assert.equal(landing("general", "cloud"), "integrations#cloud-access", "a title beginning with the query ranks above a mention in the middle")
  assert.equal(landing("agents", "telemetry"), "general#send-mako")
  assert.equal(landing("agents", "error reports"), "general#error-reports")
  assert.equal(landing("agents", "commit template"), "git#commit-instructions")
  assert.equal(landing("general", "woodblock"), "appearance#art-style")
  assert.equal(landing("general", "glass"), "appearance#material")
  assert.equal(landing("general", "animated"), "appearance#background-motion")
  assert.equal(landing("general", "reader"), "appearance#chat-style")
  assert.equal(landing("models", "rules"), "rules#")
  assert.equal(landing("general", "skills"), "skills#")
  assert.equal(landing("agents", "git"), "git#")
  assert.equal(landing("agents", "mcp"), "mcp#mcp-servers")
  assert.equal(landing("agents", "cloud instruction"), "rules#your-instruction-files-in-the-cloud")
  assert.equal(landing("models", "agents may add skills"), "skills#agents-may-add-skills")
  assert.equal(landing("agents", "lid"), "general#keep-awake", "'lid' opens General at the Mac-awake choice")
  for (const query of ["offline reading", "read while this computer sleeps", "server copies"])
    assert.equal(landing("general", query), "account#read-while-this-computer-sleeps", "both names keep the original deep link")
  assert.equal(landing("general", "lid"), "general#keep-awake", "and stays there as it's typed")
  assert.equal(landing("general", "badge"), "general#count-on-the-app-icon", "'badge' lands on the app icon's count")
  assert.equal(landing("general", "rewind"), "storage#rewind-checkpoints", "a word for a setting on another page opens that page")
  assert.equal(landing("agents", ""), undefined, "an empty search goes nowhere")
  assert.equal(landing("agents", "zzzz-no-such-setting"), undefined, "nor one nothing answers")
  const general = SETTINGS_SECTIONS.find((section) => section.id === "general")!
  assert.ok(matchedRows(general, "lid").some((row) => rowLink(general, row) === "general#keep-awake"), "the nav lists the Mac-awake choice under General")
  assert.equal(landing("agents", "memory"), "rules#saved-lessons")
  assert.equal(landing("agents", "tidy"), "general#automations")
  assert.equal(landing("agents", "git depth"), "git#depth")
  console.log("PASS: Enter opens named pages, exact controls, multiword searches and aliases")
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
