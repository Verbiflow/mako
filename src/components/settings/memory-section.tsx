import { usePreferenceScope, type PreferenceScope } from "@/state/preference"
import { useEffect, useId, useMemo, useState, type KeyboardEvent } from "react"
import { toast } from "sonner"
import {
  learnedItems,
  RULE_LAYER_CHARS,
  rulesAboveLearned,
  withLearned,
  withRulesAbove,
  type KeptNotes,
  type Remembered,
} from "@mako/host/contracts/apexes"
import { MEMORY_LESSON_CHARS, MEMORY_TOPIC_CHARS, type Memory } from "@mako/host/contracts/memory"
import { APEX_WORD, FIN_WORD } from "@mako/host/contracts/agents"
import { ROLE_READERS, ROLE_RULES, ROLE_RULES_CHARS, type RoleRules } from "@mako/host/contracts/fin-tuning"
import { capitalized } from "@mako/host/contracts/children"
import { localWords } from "@mako/protocol/computer-words"
import { Action, FIELD, Field, SettingRow, Toggle } from "@/components/ui/kit"
import { setPref, usePrefs } from "@/state/prefs"
import { Skeleton } from "@/components/ui/skeleton"
import { GlobalInstructionsRow } from "./global-instructions-row"
import { copyAge } from "@/lib/format"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"
import { cn } from "@/lib/utils"
import { forgetMemory, putMemory, readRemembered, saveRule, useApexes } from "@/state/apexes"
import { loadFinDefaults, saveRoleRules, useFinDefaults } from "@/state/fin-defaults"
import { useSyncedText } from "@/lib/synced-text"
import { NewerWords } from "./newer-words"

/*
 * Settings › Rules & skills: everything agents are told to remember, in one place, by who reads it. The person's rules that
 * follow their account (every Apex, every Fin), their own layers on this Mac (everywhere, and in each folder), the
 * lessons agents saved with `memory_save`, and each Apex's notes (its rules, what it learned, its Fins' rules). Each
 * says where it came from and when, and edits or forgets in place, into the one file or preference it's kept in:
 * the account's for its own two, `rule-layers.json` for the layers and lessons, the Apex's RULES.md and FIN-RULES.md.
 * Nothing here is a copy, so what's forgotten is gone from every agent's next note (it's told the old words no longer
 * apply), on every window, and on every device the account reaches for its own two.
 */

interface Entry {
  key: string
  title: string
  text: string
  /** Where it came from, in a few words. */
  source: string
  /** The person's own words it came from, when it keeps them. */
  quote?: string
  at?: number
  /** What `at` is of: "saved", "changed", "confirmed". */
  atWord?: string
  edit: EditKind
  /** What the toast after Forget calls it, when its title alone doesn't say ("Learned"). */
  named?: string
  /** Forgets it now; answers how to put it back, or undefined when nothing was forgotten. */
  forget?: () => Promise<Undo | undefined>
}

/** Puts back what Forget took. */
type Undo = () => void

type EditKind =
  | { kind: "text"; max: number; placeholder: string; save: (text: string) => Promise<boolean> }
  | { kind: "lesson"; topic: string; save: (topic: string, lesson: string) => Promise<boolean> }

interface Group {
  key: string
  label: string
  /** Who reads what's in it. */
  readers: string
  /** What the person should know about where it reaches: a folder whose rules can't follow the account. */
  note?: string
  entries: Entry[]
}

/** Why a folder's rules and lessons stay on this device, said where they're listed (`Remembered.staying`): the same words on every platform. */
const STAYS_ON_DEVICE = "Stays on this device: this folder isn't a GitHub repository or a project folder of them, so your other devices can't tell it's the same folder."

const folderName = (folder: string) => folder.split(/[\\/]/).filter(Boolean).at(-1) ?? folder

export function MemorySection() {
  const scope = usePreferenceScope()
  const editRules = usePrefs((state) => state.agentsEditRules)
  const changed = useApexes((state) => state.rulesAt)
  const finReading = useFinDefaults((state) => state.reading)
  const [kept, setKept] = useState<Remembered | undefined>()
  const [failed, setFailed] = useState(false)
  const [query, setQuery] = useState("")
  const [again, setAgain] = useState(0)
  useEffect(() => {
    if (!finReading) void loadFinDefaults()
  }, [finReading])
  useEffect(() => {
    let live = true
    void readRemembered().then((read) => {
      if (!live) return
      if (read) setKept(read)
      setFailed(!read)
    })
    return () => {
      live = false
    }
  }, [changed, again])
  const groups = useMemo(() => (kept ? rememberedGroups(kept, finReading?.policy ?? {}, finReading?.roleRulesAt ?? {}, scope) : []), [kept, finReading, scope])
  const term = query.trim().toLowerCase()
  const shown = term
    ? groups.map((group) => ({ ...group, entries: group.entries.filter((entry) => [entry.title, entry.text, entry.source, entry.quote ?? "", group.label].some((words) => words.toLowerCase().includes(term))) })).filter((group) => group.entries.length)
    : groups
  const lessons = kept ? kept.memories.filter((memory) => !memory.supersededBy).length + kept.notes.reduce((sum, notes) => sum + learnedItems(notes.rules ?? "").length, 0) : 0
  return (
    <div data-memory-section className="flex flex-col gap-8">
      <SettingRow title="Agents may change rules" description="Off: a rule an agent adds to, or takes out of, this folder's rules or yours waits in the Inbox for your approval. The lessons agents save stay theirs to keep.">
        <Toggle label="Agents may change rules" on={editRules} onChange={() => setPref("agentsEditRules", !editRules)} />
      </SettingRow>
      <div className="flex items-end justify-between gap-6">
        <p className="max-w-[34rem] text-label leading-relaxed text-muted-foreground">
          What your agents carry into their work: your rules, the lessons they saved, and each {APEX_WORD}'s notes. Edit
          or forget any of it here; agents that read it are told with their next message.
        </p>
        {lessons > 6 ? (
          <Field value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search" aria-label="Search what agents remember" className="w-44 shrink-0" />
        ) : null}
      </div>
      {!kept ? (
        failed ? (
          <p className="flex items-center gap-2 text-label text-faint">
            Mako couldn't read what agents remember.
            <Action size="xs" tone="quiet" onClick={() => setAgain((count) => count + 1)}>Read again</Action>
          </p>
        ) : (
          <div className="flex flex-col gap-3" aria-hidden>
            <Skeleton className="h-3 w-40" />
            <Skeleton className="h-3 w-72" />
            <Skeleton className="h-3 w-56" />
          </div>
        )
      ) : shown.length === 0 ? (
        <p data-memory-none className="text-label text-faint">Nothing matches “{query.trim()}”.</p>
      ) : (
        shown.map((group) => <MemoryGroup key={group.key === "account" ? scope.generation : group.key} group={group} />)
      )}
      <GlobalInstructionsRow />
    </div>
  )
}

function MemoryGroup({ group }: { group: Group }) {
  return (
    <section data-memory-group={group.key} aria-label={group.label} className="flex flex-col gap-1">
      <div className="flex items-baseline gap-2 px-2 pb-1">
        <h3 className="truncate text-ui font-medium">{group.label}</h3>
        <span className="truncate text-label text-faint">{group.readers}</span>
      </div>
      {group.note ? <p className="px-2 pb-1 text-label text-muted-foreground">{group.note}</p> : null}
      {group.entries.map((entry) => (
        <MemoryRow key={entry.key} entry={entry} />
      ))}
    </section>
  )
}

function MemoryRow({ entry }: { entry: Entry }) {
  const [editing, setEditing] = useState(false)
  const when = entry.at ? `${entry.atWord ?? "changed"} ${copyAge(entry.at)}` : undefined
  const forget = async () => {
    const undo = await entry.forget?.()
    if (!undo) return
    const named = entry.named ?? entry.title
    toast(`Forgot “${named.length > 48 ? `${named.slice(0, 47).trimEnd()}…` : named}”`, {
      description: "Agents that read it are told it no longer applies.",
      duration: ACTION_TOAST_MS,
      action: { label: "Undo", onClick: undo },
    })
  }
  return (
    <div data-memory-entry={entry.key} className="group/memory flex flex-col px-2 py-2 transition-colors duration-100 hover:bg-fill-hover focus-within:bg-fill-hover">
      <div className="flex items-baseline gap-3">
        <span className="min-w-0 flex-1 truncate text-ui text-foreground">{entry.title}</span>
        {!editing ? (
          <span className={cn("flex shrink-0 items-center gap-0.5 transition-opacity duration-100", entry.text && "opacity-0 group-hover/memory:opacity-100 group-focus-within/memory:opacity-100")}>
            <Action size="xs" tone="quiet" data-memory-edit onClick={() => setEditing(true)}>{entry.text ? "Edit" : "Write"}</Action>
            {entry.forget && entry.text ? <Action size="xs" tone="quiet" data-memory-forget onClick={() => void forget()}>Forget</Action> : null}
          </span>
        ) : null}
      </div>
      {editing ? (
        <MemoryEditor entry={entry} done={() => setEditing(false)} />
      ) : entry.text ? (
        <>
          <p className="mt-0.5 line-clamp-3 text-label leading-relaxed whitespace-pre-wrap text-muted-foreground">{entry.text}</p>
          {entry.quote ? <p data-memory-quote className="mt-1 line-clamp-2 text-label leading-relaxed text-faint italic">“{entry.quote}”</p> : null}
        </>
      ) : (
        <p className="mt-0.5 text-label text-faint">{entry.edit.kind === "text" ? entry.edit.placeholder : ""}</p>
      )}
      {entry.text && !editing ? <p className="mt-1 truncate text-label text-faint">{[entry.source, when].filter(Boolean).join(" · ")}</p> : null}
    </div>
  )
}

function MemoryEditor({ entry, done }: { entry: Entry; done: () => void }) {
  const edit = entry.edit
  const [topic, setTopic] = useState(edit.kind === "lesson" ? edit.topic : "")
  // The words as kept now: untouched they follow a newer save (another device, an agent's approved proposal), and
  // being edited they're the person's until they choose (`useSyncedText`).
  const field = useSyncedText(entry.text)
  const text = field.text
  const newerId = useId()
  const write = async (words: string) => {
    if (edit.kind === "lesson") {
      if (!topic.trim() || !words.trim()) return
      if ((topic.trim() === edit.topic && !field.edited) || (await edit.save(topic.trim(), words.trim()))) done()
      return
    }
    if (!field.edited || words.trim() === entry.text.trim() || (await edit.save(words.trim()))) done()
  }
  // With newer words pending, Save waits on the line that offers them.
  const save = () => (field.newer === undefined ? write(text) : Promise.resolve())
  const keys = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      done()
    } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey || !(event.currentTarget instanceof HTMLTextAreaElement))) {
      event.preventDefault()
      void save()
    }
  }
  return (
    <div className="mt-1.5 flex flex-col gap-1.5">
      {edit.kind === "lesson" ? (
        <Field data-memory-topic value={topic} maxLength={MEMORY_TOPIC_CHARS} onChange={(event) => setTopic(event.target.value)} onKeyDown={keys} aria-label="Topic" placeholder="Topic" />
      ) : null}
      <textarea
        autoFocus
        data-memory-text
        value={text}
        maxLength={edit.kind === "lesson" ? MEMORY_LESSON_CHARS : edit.max}
        placeholder={edit.kind === "text" ? edit.placeholder : "The lesson, in a sentence or two"}
        onChange={(event) => field.change(event.target.value)}
        onKeyDown={keys}
        aria-label={entry.title}
        aria-describedby={field.newer !== undefined ? newerId : undefined}
        className={cn(FIELD, "h-auto min-h-16 resize-none py-2 leading-snug [field-sizing:content]")}
      />
      {field.newer !== undefined ? (
        <NewerWords
          id={newerId}
          marker={{ "data-memory-newer": entry.key }}
          newer={field.newer}
          keep={() => {
            field.keepMine()
            void write(text)
          }}
          take={field.reset}
        />
      ) : null}
      <div className="flex items-center gap-1 text-label text-faint">
        <span>⌘↩ saves · Esc puts it back</span>
        <span className="flex-1" />
        <Action size="xs" tone="quiet" onClick={done}>Cancel</Action>
        <Action size="xs" tone="quiet" data-memory-save onClick={() => void save()}>Save</Action>
      </div>
    </div>
  )
}

/**
 * A lesson's words of where it came from: who said it (the person, in their quoted words, or the agent from the work),
 * the Thread whose agent saved it as its row names it now, and the older one it replaced.
 */
function lessonSource(memory: Memory, titles: Readonly<Record<string, string>>, scope: string, replaced: Memory | undefined): string {
  const by = memory.by ? titles[memory.by] : undefined
  const saved = by ? `saved by the agent in “${by}”` : "saved by an agent"
  const said = memory.saidBy === "person" ? `You said it, ${saved}` : capitalized(saved)
  return [memory.kind === "decision" ? "Decision" : undefined, said, scope, replaced ? `replaces “${replaced.topic}”` : undefined].filter(Boolean).join(" · ")
}

function lessonEntry(memory: Memory, kept: Pick<Remembered, "memories" | "titles">, scope: string): Entry {
  const replaced = kept.memories.find((older) => older.supersededBy === memory.id)
  return {
    key: `memory:${memory.id}`,
    title: memory.topic,
    text: memory.lesson,
    source: lessonSource(memory, kept.titles, scope, replaced),
    ...(memory.quote && { quote: memory.quote }),
    at: memory.confirmedAt,
    atWord: memory.kind === "decision" ? (memory.confirmedAt > memory.savedAt ? "confirmed" : "decided") : memory.confirmedAt > memory.savedAt ? "confirmed" : "saved",
    edit: { kind: "lesson", topic: memory.topic, save: (topic, lesson) => putMemory({ ...memory, topic, lesson, confirmedAt: Date.now() }) },
    forget: async () => {
      await forgetMemory(memory.id)
      return () => void putMemory(memory)
    },
  }
}

/** One of the person's own layers on this Mac, saved whole into `rule-layers.json`. */
function layerEntry(key: string, title: string, text: string, at: number | undefined, source: string, placeholder: string, save: (text: string) => Promise<boolean>): Entry {
  return {
    key,
    title,
    text,
    source,
    ...(at !== undefined && { at }),
    edit: { kind: "text", max: RULE_LAYER_CHARS, placeholder, save },
    forget: async () => ((await save("")) ? () => void save(text) : undefined),
  }
}

function notesGroup(notes: KeptNotes): Group {
  const rules = notes.rules ?? ""
  const above = rulesAboveLearned(rules)
  const at = { thread: notes.thread }
  const saveRules = (next: string) => saveRule("apex", next, at)
  const entries: Entry[] = [{
    key: `apex:${notes.thread}`,
    title: "Its rules",
    text: above,
    source: `RULES.md · written by ${notes.name} or you`,
    ...(notes.rulesAt !== undefined && { at: notes.rulesAt }),
    edit: { kind: "text", max: RULE_LAYER_CHARS, placeholder: `What ${notes.name} follows: what to report, what never to do`, save: (text) => saveRules(withRulesAbove(rules, text)) },
    forget: async () => ((await saveRules(withRulesAbove(rules, ""))) ? () => void saveRules(rules) : undefined),
  }]
  for (const item of learnedItems(rules)) {
    const day = item.date ? Date.parse(`${item.date}T12:00:00`) : Number.NaN
    entries.push({
      key: `learned:${notes.thread}:${item.index}`,
      title: "Learned",
      text: item.text,
      named: item.text,
      source: `RULES.md · a correction ${notes.name} wrote down`,
      ...(Number.isFinite(day) && { at: day, atWord: "written" }),
      edit: { kind: "text", max: RULE_LAYER_CHARS, placeholder: "What it learned", save: (text) => saveRules(withLearned(rules, item.index, text)) },
      forget: async () => ((await saveRules(withLearned(rules, item.index))) ? () => void saveRules(rules) : undefined),
    })
  }
  if (notes.finRules) {
    const finRules = notes.finRules
    const saveFins = (next: string) => saveRule("apex-fins", next, at)
    entries.push({
      key: `apex-fins:${notes.thread}`,
      title: `Its ${FIN_WORD}s' rules`,
      text: finRules,
      source: `FIN-RULES.md · every ${FIN_WORD} of ${notes.name} reads it`,
      ...(notes.finRulesAt !== undefined && { at: notes.finRulesAt }),
      edit: { kind: "text", max: RULE_LAYER_CHARS, placeholder: `What every ${FIN_WORD} of ${notes.name} follows`, save: saveFins },
      forget: async () => ((await saveFins("")) ? () => void saveFins(finRules) : undefined),
    })
  }
  return {
    key: `apex:${notes.thread}`,
    label: notes.name,
    readers: notes.deliberate ? `${APEX_WORD}${notes.folder ? ` in ${folderName(notes.folder)}` : ""}` : `Leads ${FIN_WORD}s${notes.folder ? ` in ${folderName(notes.folder)}` : ""}`,
    entries: entries.filter((entry) => entry.text || entry.key.startsWith("apex:")),
  }
}

/**
 * What Settings › Rules & skills lists, by who reads it, most general first: the account's, everywhere on this Mac, each
 * folder, each Apex. "Your rules" is always offered, so there's a first thing to write before anything is kept.
 */
function rememberedGroups(kept: Remembered, policy: Partial<Record<RoleRules, string>>, roleAt: Partial<Record<RoleRules, number>>, scope: PreferenceScope): Group[] {
  const groups: Group[] = []
  const role = (key: RoleRules, title: string, readers: string): Entry[] => {
    const text = policy[key] ?? ""
    if (!text) return []
    const save = (next: string) => saveRoleRules(key, next, scope).then(() => true, () => {
      toast.error("Your rules weren't saved", { description: "Mako keeps what was there; try again in a moment." })
      return false
    })
    return [{
      key: `role:${key}`,
      title,
      text,
      source: `Follows your account to every device · ${readers}`,
      ...(roleAt[key] !== undefined && { at: roleAt[key] }),
      edit: { kind: "text", max: ROLE_RULES_CHARS, placeholder: title, save },
      forget: async () => ((await save("")) ? () => void save(text) : undefined),
    }]
  }
  const account = ROLE_RULES.flatMap((key) => role(key, capitalized(ROLE_READERS[key]), `also in Settings › ${FIN_WORD}s`))
  if (account.length) groups.push({ key: "account", label: "Your account", readers: "Every Thread and Fin, on every device", entries: account })

  // What agents read: a lesson another replaced is said only under the one that replaced it.
  const read = kept.memories.filter((memory) => !memory.supersededBy)
  const you = kept.layers.find((layer) => layer.layer === "you")
  groups.push({
    key: "you",
    label: "You, everywhere",
    readers: localWords("Every Thread you start on this Mac"),
    entries: [
      layerEntry("layer:you", "Your rules", you?.text ?? "", you?.at, "Written by you", "How you like work done, everywhere: tone, reviews, what never to do", (text) => saveRule("you", text, {})),
      ...read.filter((memory) => memory.scope === "you").sort(newest).map((memory) => lessonEntry(memory, kept, "for you everywhere")),
    ],
  })

  const folders = new Set<string>()
  for (const layer of kept.layers) if (layer.folder) folders.add(layer.folder)
  for (const memory of read) if (memory.folder && memory.scope !== "you") folders.add(memory.folder)
  for (const folder of [...folders].sort((left, right) => folderName(left).localeCompare(folderName(right)))) {
    const name = folderName(folder)
    const own = kept.layers.find((layer) => layer.layer === "you-folder" && layer.folder === folder)
    const shared = kept.layers.find((layer) => layer.layer === "folder" && layer.folder === folder)
    const entries: Entry[] = []
    if (own) entries.push(layerEntry(`layer:you-folder:${folder}`, `Your rules in ${name}`, own.text, own.at, "Written by you · Threads you start here", "How you like work done in this folder", (text) => saveRule("you-folder", text, { folder })))
    if (shared) entries.push(layerEntry(`layer:folder:${folder}`, `Rules for ${name}`, shared.text, shared.at, "Written by you · every Thread here, whoever starts it", "What every Thread here follows: commands, checks, conventions", (text) => saveRule("folder", text, { folder })))
    for (const memory of read.filter((each) => each.folder === folder && each.scope !== "you").sort(newest)) {
      entries.push(lessonEntry(memory, kept, memory.scope === "you-folder" ? `for you in ${name}` : `for every Thread in ${name}`))
    }
    const stays = kept.staying?.includes(folder)
    groups.push({ key: `folder:${folder}`, label: name, readers: folder, ...(stays && { note: STAYS_ON_DEVICE }), entries })
  }

  for (const notes of [...kept.notes].sort((left, right) => left.name.localeCompare(right.name))) groups.push(notesGroup(notes))
  return groups
}

function newest(left: Memory, right: Memory): number {
  return right.confirmedAt - left.confirmedAt
}
