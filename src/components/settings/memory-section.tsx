import { usePreferenceScope } from "@/state/preference"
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
import { RoleRules } from "./role-rules"
import { targetLine } from "./agent-reads"
import { providers, useProviders } from "@/state/providers"
import { capitalized } from "@mako/host/contracts/children"
import { Action, FIELD, Field, SettingRow, Toggle } from "@/components/ui/kit"
import { setPref, usePrefs } from "@/state/prefs"
import { Skeleton } from "@/components/ui/skeleton"
import { GlobalInstructionsRow } from "./global-instructions-row"
import { copyAge } from "@/lib/format"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"
import { cn } from "@/lib/utils"
import { forgetMemory, putMemory, readRemembered, saveRule, useApexes } from "@/state/apexes"
import { loadFinDefaults, useFinDefaults } from "@/state/fin-defaults"
import { useSyncedText } from "@/lib/synced-text"
import { NewerWords } from "./newer-words"

interface Entry {
  key: string
  learned?: true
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
  path?: string
  note?: string
  entries: Entry[]
}

const folderName = (folder: string) => folder.split(/[\\/]/).filter(Boolean).at(-1) ?? folder

export function MemorySection() {
  const scope = usePreferenceScope()
  return <MemoryPage key={scope.generation} local={scope.localScope === "local"} />
}

function MemoryPage({ local }: { local: boolean }) {
  const editRules = usePrefs((state) => state.agentsEditRules)
  const changed = useApexes((state) => state.rulesAt)
  const profiles = useProviders((state) => state.profiles)
  const failedRoles = useFinDefaults((state) => state.failed)
  const [kept, setKept] = useState<Remembered | undefined>()
  const [failed, setFailed] = useState(false)
  const [query, setQuery] = useState("")
  const [again, setAgain] = useState(0)
  useEffect(() => {
    void providers.loadListed()
    void loadFinDefaults()
  }, [])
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
  const groups = useMemo(() => (kept ? rememberedGroups(kept) : []), [kept])
  const term = query.trim().toLowerCase()
  const matches = (lessons: boolean) => groups.flatMap((group) => {
    const entries = group.entries.filter((entry) => {
      if (Boolean(entry.learned) !== lessons) return false
      return !term || [entry.title, entry.text, entry.source, entry.quote, group.label, group.readers, group.path, group.note]
        .some((words) => words?.toLowerCase().includes(term))
    })
    return entries.length ? [<MemoryGroup key={group.key} group={group} entries={entries} lessons={lessons} />] : []
  })
  const rules = matches(false)
  const lessons = matches(true)
  return (
    <div data-memory-section className="flex min-w-0 flex-col gap-6 [overflow-wrap:anywhere]">
      <div className="flex flex-col gap-3">
        <p className="text-ui leading-relaxed text-muted-foreground">
          Rules guide agents from your next message. Agents recall saved lessons when relevant.
        </p>
        <details className="text-label text-muted-foreground">
          <summary className="w-fit cursor-pointer font-medium text-foreground">
            {local ? "This device only · How sync works" : "What syncs across devices?"}
          </summary>
          <div className="mt-2 flex flex-col gap-2 leading-relaxed">
            <p>Personal rules, role rules and personal lessons follow your account. Signed-out changes stay separate on this device.</p>
            <p>Project rules and lessons sync when Mako can match the GitHub repository or group of repositories. Offline changes can take time to reach other devices.</p>
            <p>Agents save lessons by topic in MEMORY.md. An Apex follows its own RULES.md. Its Fins follow FIN-RULES.md. These files move with the Thread, along with its working notes in NOTES.md.</p>
            <p>Project instructions like AGENTS.md live in the repository. Edit those files in the project.</p>
          </div>
        </details>
        <div className="flex flex-wrap items-center gap-2">
          <Field value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search rules and lessons" aria-label="Search what agents remember" className="min-w-0 flex-1" />
          {term ? <Action size="sm" tone="quiet" onClick={() => setQuery("")}>Clear search</Action> : null}
        </div>
      </div>
      {failed ? (
        <p className="flex items-center gap-2 text-label text-faint">
          Mako couldn't read what agents remember.
          <Action size="xs" tone="quiet" onClick={() => setAgain((count) => count + 1)}>Read again</Action>
        </p>
      ) : !kept ? (
        <div className="flex flex-col gap-3" aria-hidden>
          <Skeleton className="h-3 w-40" />
          <Skeleton className="h-3 w-72" />
          <Skeleton className="h-3 w-56" />
        </div>
      ) : rules.length ? rules : (
        <p data-memory-none className="text-label text-faint">No personal, folder or Apex rules match “{query.trim()}”.</p>
      )}
      <section id="saved-lessons" className="flex scroll-mt-6 flex-col gap-4 border-t border-hairline pt-5">
        <div>
          <h3 className="text-title font-medium">Saved lessons</h3>
          <p className="text-label text-muted-foreground">Agents can recall these when relevant. Forget removes a lesson from future recall.</p>
        </div>
        {kept && !lessons.length ? (
          <p className="text-label text-muted-foreground">{term ? `No lessons match “${query.trim()}”.` : "No lessons yet. Try asking an agent to remember how to run your tests."}</p>
        ) : lessons}
      </section>
      <section id="account-rules" className="flex scroll-mt-6 flex-col gap-4 border-t border-hairline pt-5">
        <div>
          <h3 className="text-title font-medium">Role rules</h3>
          <p className="text-label text-muted-foreground">These rules apply by role across projects. Leaving a field saves it.</p>
        </div>
        {failedRoles ? <Action className="self-start" tone="tonal" onClick={() => void loadFinDefaults()}>Retry loading role rules</Action> : null}
        <RoleRules target={(target) => targetLine(target, profiles)} filter={term} />
      </section>
      {!term ? (
        <div className="flex flex-col gap-4 border-t border-hairline pt-5">
          <SettingRow title="Agents may change rules" description="When off, you review changes to personal and folder rules in the Inbox. Agents can still save lessons.">
            <Toggle label="Agents may change rules" on={editRules} onChange={() => setPref("agentsEditRules", !editRules)} />
          </SettingRow>
          <GlobalInstructionsRow />
        </div>
      ) : null}
    </div>
  )
}

function MemoryGroup({ group, entries, lessons }: { group: Group; entries: Entry[]; lessons: boolean }) {
  return (
    <section data-memory-group={group.key} data-memory-kind={lessons ? "lessons" : "rules"} aria-label={group.label} className="flex flex-col gap-1">
      <div className="flex flex-wrap items-baseline gap-x-2 border-b border-hairline pb-2">
        <h3 className="text-title font-medium">{group.label}</h3>
        <span className="text-label text-muted-foreground">{group.readers}</span>
      </div>
      {group.path ? <p className="text-label text-faint">{group.path}</p> : null}
      {group.note ? <p className="pb-1 text-label text-muted-foreground">{group.note}</p> : null}
      {entries.map((entry) => (
        <MemoryRow key={entry.key} entry={entry} />
      ))}
    </section>
  )
}

function MemoryRow({ entry }: { entry: Entry }) {
  const [editing, setEditing] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const long = entry.text.length > 180 || entry.text.split("\n").length > 3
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
    <div data-memory-entry={entry.key} data-setting-row={entry.key === "layer:you" ? "your-rules" : undefined} className="flex flex-col py-2 transition-colors duration-100 hover:bg-fill-hover focus-within:bg-fill-hover">
      <div className="flex items-baseline gap-3">
        <span className="min-w-0 flex-1 text-ui text-foreground">{entry.title}</span>
        {!editing ? (
          <span className="flex shrink-0 items-center gap-0.5">
            <Action size="xs" tone="quiet" data-memory-edit onClick={() => setEditing(true)}>{entry.text ? "Edit" : "Write"}</Action>
            {entry.forget && entry.text ? <Action size="xs" tone="quiet" data-memory-forget onClick={() => void forget()}>Forget</Action> : null}
          </span>
        ) : null}
      </div>
      {editing ? (
        <MemoryEditor entry={entry} done={() => setEditing(false)} />
      ) : entry.text ? (
        <>
          <p className={cn("mt-0.5 text-ui leading-relaxed whitespace-pre-wrap text-muted-foreground", long && !expanded && "line-clamp-3")}>{entry.text}</p>
          {long ? <button type="button" className="w-fit text-label font-medium" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? "Show less" : "Show more"}</button> : null}
          {entry.quote ? <p data-memory-quote className="mt-1 text-label leading-relaxed text-faint italic">“{entry.quote}”</p> : null}
        </>
      ) : (
        <p className="mt-0.5 text-label text-faint">{entry.edit.kind === "text" ? entry.edit.placeholder : ""}</p>
      )}
      {entry.text && !editing ? <p className="mt-1 text-label text-faint">{[entry.source, when].filter(Boolean).join(" · ")}</p> : null}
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
        <Field data-takes-escape data-memory-topic value={topic} maxLength={MEMORY_TOPIC_CHARS} onChange={(event) => setTopic(event.target.value)} onKeyDown={keys} aria-label="Topic" placeholder="Topic" />
      ) : null}
      <textarea
        autoFocus
        data-takes-escape
        data-memory-text
        value={text}
        maxLength={edit.kind === "lesson" ? MEMORY_LESSON_CHARS : edit.max}
        placeholder={edit.kind === "text" ? edit.placeholder : "The lesson, in a sentence or two"}
        onChange={(event) => field.change(event.target.value)}
        onKeyDown={keys}
        aria-label={entry.title}
        aria-describedby={field.newer !== undefined ? newerId : undefined}
        className={cn(FIELD, "h-auto min-h-16 max-h-64 resize-none py-2 leading-snug [field-sizing:content]")}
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
      <div className="flex flex-wrap items-center gap-1 text-label text-faint">
        <span>Esc cancels</span>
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
    learned: true,
    text: memory.lesson,
    source: lessonSource(memory, kept.titles, scope, replaced),
    ...(memory.quote && { quote: memory.quote }),
    at: memory.confirmedAt,
    atWord: memory.kind === "decision" ? (memory.confirmedAt > memory.savedAt ? "confirmed" : "decided") : memory.confirmedAt > memory.savedAt ? "confirmed" : "saved",
    edit: { kind: "lesson", topic: memory.topic, save: (topic, lesson) => putMemory({ ...memory, topic, lesson, confirmedAt: Date.now() }) },
    forget: async () => {
      if (!(await forgetMemory(memory.id))) return undefined
      return () => void putMemory(memory)
    },
  }
}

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
    title: `Rules for ${notes.name}`,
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
      learned: true,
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
    note: "These files move with this Thread.",
    entries: entries.filter((entry) => entry.text || entry.key.startsWith("apex:")),
  }
}

/**
 * What Settings › Rules & memory lists, by who reads it, most general first: personal rules, each
 * folder, each Apex. "Your rules" is always offered, so there's a first thing to write before anything is kept.
 */
function rememberedGroups(kept: Remembered): Group[] {
  const groups: Group[] = []
  // What agents read: a lesson another replaced is said only under the one that replaced it.
  const read = kept.memories.filter((memory) => !memory.supersededBy)
  const you = kept.layers.find((layer) => layer.layer === "you")
  groups.push({
    key: "you",
    label: "Personal",
    readers: "All your Threads across projects",
    entries: [
      layerEntry("layer:you", "Your rules", you?.text ?? "", you?.at, "Personal rules", "For example, ask before pushing changes.", (text) => saveRule("you", text, {})),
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
    if (own) entries.push(layerEntry(`layer:you-folder:${folder}`, `Your rules in ${name}`, own.text, own.at, "Your Threads in this project", "How you like work done in this folder", (text) => saveRule("you-folder", text, { folder })))
    if (shared) entries.push(layerEntry(`layer:folder:${folder}`, `Rules for ${name}`, shared.text, shared.at, "Shared rule · Every Thread in this project", "What every Thread here follows: commands, checks, conventions", (text) => saveRule("folder", text, { folder })))
    for (const memory of read.filter((each) => each.folder === folder && each.scope !== "you").sort(newest)) {
      entries.push(lessonEntry(memory, kept, memory.scope === "you-folder" ? `for you in ${name}` : `for every Thread in ${name}`))
    }
    const stays = kept.staying?.includes(folder)
    groups.push({ key: `folder:${folder}`, label: name, readers: "Project", path: folder, ...(stays && { note: "This device only · Mako couldn’t match this folder to a GitHub project." }), entries })
  }

  for (const notes of [...kept.notes].sort((left, right) => left.name.localeCompare(right.name))) groups.push(notesGroup(notes))
  return groups
}

function newest(left: Memory, right: Memory): number {
  return right.confirmedAt - left.confirmedAt
}
