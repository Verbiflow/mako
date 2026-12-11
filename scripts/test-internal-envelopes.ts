import assert from "node:assert/strict"
import { isInternalTag, isOpenCodeInstruction, onlyForTheAgent, startsInternal, userTextFrom, withoutInternalEnvelopes, type DecodedEntry } from "@mako/sessions"
import { cleanEntry, NOTE_TO_THE_AGENT } from "@mako/sessions/entry-sink"

/**
 * Words for the agent never reach the person as markup (`packages/sessions/src/internal-envelopes.ts`): one rule names
 * them, and every transcript surface reads entries it has cleaned.
 */

// OpenCode 2.4 starts every fork with this synthetic message, for its model only.
const FORK_NOTICE = `<fork-notice>
This conversation is a fork of another conversation, copied up to the previous message. The original conversation keeps going on its own and may be active right now, as may other forks of it.
- Otherwise work normally: new tasks need no extra checks, branches or questions.
</fork-notice>`

// Which tags are words for the agent: the ones harnesses use, by name, and any of Mako's own.
for (const name of ["system-reminder", "fork-notice", "SYSTEM-REMINDER", "mako-local-control", "mako_transcript", "mako-plan-context", "task-notification"])
  assert.equal(isInternalTag(name), true, `${name} is for the agent`)
for (const name of ["div", "details", "shell", "subagent", "makooo"]) assert.equal(isInternalTag(name), false, `${name} is not`)

// A harness's own message that is only that is for its model: tags by name or by their compound shape, and Mako's lines.
assert.equal(onlyForTheAgent(FORK_NOTICE), true, "OpenCode's fork notice")
assert.equal(onlyForTheAgent("<system-reminder>\nYou are in plan mode.\n</system-reminder>"), true, "Plan mode's reminder")
assert.equal(onlyForTheAgent("<plan_mode_exit>\nGo ahead.\n</plan_mode_exit>"), true, "a harness tag nobody listed yet, by its shape")
assert.equal(onlyForTheAgent("[mako · from your lead (agent), not the person]\n<mako-reports>\n…\n</mako-reports>"), true, "Mako's heading and its own tag")
assert.equal(onlyForTheAgent("The server restarted while you were working."), false, "a notice in prose is the person's to read")
assert.equal(onlyForTheAgent("<div>hello</div>"), false, "markup that isn't a harness's own isn't taken for it")
assert.equal(onlyForTheAgent(`${FORK_NOTICE}\nAnd here is what happened.`), false, "words after it are kept")
assert.equal(onlyForTheAgent(""), false)

// OpenCode: the fork notice is an instruction, never a notice line; a background command's notice still is one.
assert.equal(isOpenCodeInstruction({ text: FORK_NOTICE, description: "Fork notice" }), true, "the fork notice opens no turn and draws no line")
assert.equal(isOpenCodeInstruction({ text: "<system-reminder>plan</system-reminder>" }), true)
assert.equal(isOpenCodeInstruction({ text: '<shell id="sh_1" state="completed" command="npm test">\nok\n</shell>', source: "shell", state: "completed" }), false, "a finished command is a notice")
assert.equal(isOpenCodeInstruction({ text: "The server restarted while you were working." }), false, "OpenCode's own words are a notice")

// The person's words: what the agent was told ahead of them goes, whichever tag.
assert.equal(withoutInternalEnvelopes(`${FORK_NOTICE}\n\nPort the shader cache`), "Port the shader cache")
assert.equal(withoutInternalEnvelopes("<details>kept</details> words"), "<details>kept</details> words", "a person's markup stays")
assert.equal(startsInternal("<fork-notice>…"), true)
assert.equal(startsInternal("Port <fork-notice>"), false)
assert.equal(startsInternal("<mako-local-control>incomplete"), false, "Mako writes its own tags whole: an unclosed one is the person's")
assert.equal(userTextFrom("<fork-notice>unclosed"), undefined, "a harness's tag, closed or not, was never the person's")
assert.equal(userTextFrom(`<system-reminder>be brief</system-reminder>\n${FORK_NOTICE}\nPort the shader cache`), "Port the shader cache", "every leading envelope goes")
assert.equal(userTextFrom(FORK_NOTICE), undefined, "a message that was only for the agent has no words of the person's")
assert.equal(userTextFrom("<mako-local-control>\nTools.\n</mako-local-control>\n\nFix the retry"), "Fix the retry")

// The shared boundary every saved transcript passes: a notice that kept such words loses the markup.
const notice = (label: string, body?: string): DecodedEntry => ({ kind: "event", id: "e1", label, ...(body !== undefined && { body }) })
const only = notice(FORK_NOTICE, FORK_NOTICE)
cleanEntry(only)
assert.deepEqual(only, { kind: "event", id: "e1", label: NOTE_TO_THE_AGENT }, "all for the agent: a quiet line, no markup and nothing to open")
const mixed = notice("<system-reminder>be brief</system-reminder> The server restarted while you were working.")
cleanEntry(mixed)
assert.equal(mixed.kind === "event" && mixed.label, "The server restarted while you were working.", "what's left is the line")
const plain = notice("Background command finished")
cleanEntry(plain)
assert.equal(plain.kind === "event" && plain.label, "Background command finished", "a plain notice is unchanged")

console.log("internal envelopes: which tags are the agent's, a harness's own message, OpenCode's fork notice, the person's words, the shared boundary")
