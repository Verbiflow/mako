import assert from "node:assert/strict"
import type { ConfigProposalView } from "@mako/host/contracts/config-proposals"
import { proposalForm } from "@/lib/proposal-form"

/**
 * A rule, skill, server or hook proposal as its Inbox card reads it (`src/lib/proposal-form.ts`): a lead in words, the
 * rule as prose, settings as fields, each marked in place against what it was; never a file's lines.
 * `npm run test:proposal-form`.
 */

const base = { id: "p", status: "pending", scope: "project", target: "the rules for this folder", path: "/Users/someone/app", project: "/Users/someone/app" } as const
const rule = (before: string[], after: string[]): ConfigProposalView => ({ ...base, of: "rule", change: "update", form: { fields: [], prose: { unit: "rule", before, after } } })
const KEEP = "Keep pull requests under 400 lines."
const PNPM = "Always use pnpm in this repo, never npm or yarn: `pnpm test`."

// A rule added, changed and removed: the change alone leads, in words, and the rules it leaves fold under it.
const added = proposalForm(rule([KEEP], [KEEP, PNPM]))
assert.equal(added.lead, "Adds a rule:")
assert.deepEqual(added.prose?.items, [{ text: PNPM, mark: "added" }])
assert.deepEqual(added.kept, [KEEP], "the rules it leaves as they are")
const changed = proposalForm(rule([KEEP, PNPM], ["Keep pull requests under 300 lines.", PNPM]))
assert.equal(changed.lead, "Changes a rule:")
assert.deepEqual(changed.prose?.items, [{ text: "Keep pull requests under 300 lines.", was: KEEP, mark: "changed" }], "the new one, with the one it replaces")
assert.deepEqual(changed.kept, [PNPM])
const removed = proposalForm(rule([KEEP, PNPM], [KEEP]))
assert.equal(removed.lead, "Removes a rule:")
assert.deepEqual(removed.prose?.items, [{ text: PNPM, mark: "removed" }])
assert.equal(proposalForm(rule([], [KEEP, PNPM])).lead, "Adds 2 rules:")
assert.equal(proposalForm(rule([KEEP], [PNPM, "Write tests first."])).lead, "Changes these rules:", "a mix says so")
assert.equal(proposalForm(rule([KEEP], [KEEP])).nothing, true)
console.log("PASS: a rule reads as prose: added, changed with what it was, removed struck, the rest folded")

const memory = proposalForm({ ...rule([KEEP, PNPM], [KEEP]), of: "memory" })
assert.match(memory.lead, /Replaces 2 older lessons/)
assert.deepEqual(memory.prose?.items.map((item) => item.mark), ["added", "removed", "removed"], "even a verbatim replacement retains both originals")

// A skill: its fields and paragraphs whole when added, marked in place when edited.
const skill = (change: ConfigProposalView["change"], before: string[], after: string[], fields: ConfigProposalView["form"]["fields"]): ConfigProposalView =>
  ({ ...base, of: "skill", change, target: "release", form: { fields, prose: { unit: "paragraph", before, after } } })
const newSkill = proposalForm(skill("create", [], ["Tag, then push."], [{ label: "Name", after: "release" }, { label: "Description", after: "Use to cut a release." }]))
assert.equal(newSkill.lead, "Adds this skill:")
assert.equal(newSkill.compared, false)
assert.deepEqual(newSkill.fields.map((field) => [field.label, field.value, field.mark]), [["Name", "release", "same"], ["Description", "Use to cut a release.", "same"]])
assert.deepEqual(newSkill.prose?.items, [{ text: "Tag, then push.", mark: "same" }])
const editSkill = proposalForm(skill("update", ["Tag, then push.", "Announce it."], ["Tag, push, announce.", "Announce it."], [{ label: "Name", before: "release", after: "release" }, { label: "Description", before: "Use to cut a release.", after: "Use when releasing." }]))
assert.equal(editSkill.lead, "Changes this skill, marked where it differs:")
assert.deepEqual(editSkill.fields.map((field) => [field.label, field.mark, field.was]), [["Name", "same", undefined], ["Description", "changed", "Use to cut a release."]])
assert.deepEqual(editSkill.prose?.items, [{ text: "Tag, push, announce.", was: "Tag, then push.", mark: "changed" }, { text: "Announce it.", mark: "same" }])
console.log("PASS: a skill reads as its fields and paragraphs, an edit marked in place")

// A server and a hook: settings as fields; a command keeps its letters; a removal shows what goes.
const server = proposalForm({ ...base, of: "mcp", change: "create", scope: "you", target: "linear", form: { fields: [{ label: "Connects to", after: "https://mcp.example.com/mcp", code: true }, { label: "Turned on", after: "Yes" }] } })
assert.equal(server.lead, "Adds this server to Mako's list:")
assert.deepEqual(server.fields, [{ label: "Connects to", value: "https://mcp.example.com/mcp", mark: "same", code: true }, { label: "Turned on", value: "Yes", mark: "same" }])
const hookGone = proposalForm({ ...base, of: "hook", change: "delete", target: "Stop in Claude Code", form: { fields: [{ label: "Event", before: "Stop" }, { label: "Runs", before: "say done", code: true }] } })
assert.equal(hookGone.lead, "Removes this hook:")
assert.equal(hookGone.removes, true)
assert.deepEqual(hookGone.fields.map((field) => [field.label, field.value]), [["Event", "Stop"], ["Runs", "say done"]], "what a removal takes out")
const hookEdit = proposalForm({ ...base, of: "hook", change: "update", target: "Stop in Claude Code", form: { fields: [{ label: "Event", before: "Stop", after: "Stop" }, { label: "Matches", after: "Bash" }, { label: "Runs", before: "say done", after: "say finished", code: true }] } })
assert.deepEqual(hookEdit.fields.map((field) => [field.label, field.mark, field.was]), [["Event", "same", undefined], ["Matches", "added", undefined], ["Runs", "changed", "say done"]])
console.log("PASS: servers and hooks read as settings, a removal as what it takes out")
