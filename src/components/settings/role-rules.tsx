import { usePreferenceScope } from "@/state/preference"
import { useRef, useState, type KeyboardEvent } from "react"
import { notSaved } from "@/lib/quiet-retry"
import { ChevronDownIcon } from "lucide-react"
import { ROLE_READERS, ROLE_RULES_CHARS, roleRulesPreview, type FinPolicy, type FinTarget } from "@mako/host/contracts/fin-tuning"
import { toast } from "sonner"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"
import { copyAge } from "@/lib/format"
import { Action, FIELD } from "@/components/ui/kit"
import { ROLE_FIELDS, roleLabel, roughTokens } from "@/lib/role-rules"
import { cn } from "@/lib/utils"
import { useSyncedText } from "@/lib/synced-text"
import { saveRoleRules, useFinDefaults } from "@/state/fin-defaults"
import { NewerWords } from "./newer-words"

/** The person's standing rules for every Fin, every Thread that starts Fins and every Apex, in their own words, each with what it adds to an agent's note. */
export function RoleRules({ target, filter = "" }: { filter?: string; target: (target: FinTarget) => string }) {
  const policy = useFinDefaults((state) => state.reading?.policy)
  if (!policy) return null
  const matches = ROLE_FIELDS.filter(({ role }) => !filter || [roleLabel(role), policy[role], "account rules", "role rules"].some((text) => text?.toLowerCase().includes(filter)))
  return (
    <section className="flex flex-col gap-6" aria-label="Your rules for Fins, the Threads that start them, and Apexes">
      {!matches.length ? <p className="text-label text-muted-foreground">No role rules match.</p> : null}
      {ROLE_FIELDS.map((field) => (
        <div key={field.role} hidden={!matches.includes(field)}>
          <RoleField {...field} policy={policy} target={target} />
        </div>
      ))}
    </section>
  )
}

function RoleField({ role, description, placeholder, policy, target }: (typeof ROLE_FIELDS)[number] & {
  policy: FinPolicy
  target: (target: FinTarget) => string
}) {
  const scope = usePreferenceScope()
  const saved = policy[role] ?? ""
  const at = useFinDefaults((state) => state.reading?.roleRulesAt?.[role])
  const forget = async () => {
    try {
      await saveRoleRules(role, "", scope)
      toast(`Forgot “${roleLabel(role)}”`, {
        duration: ACTION_TOAST_MS,
        action: { label: "Undo", onClick: () => void saveRoleRules(role, saved, scope).catch(() => toast.error("Couldn’t restore your rules")) },
      })
    } catch {
      toast.error("Your rules weren’t removed")
    }
  }
  // Read when the field opened and kept current: untouched it takes newer rules from another device or an agent's
  // approved proposal, and being edited it keeps the person's words and offers the newer ones (`useSyncedText`).
  const field = useSyncedText(saved)
  const text = field.text
  const [preview, setPreview] = useState(false)
  // Words a save didn't keep stay where they were typed, marked, until a save keeps them or Escape puts back the saved.
  const [unsaved, setUnsaved] = useState(false)
  // Escape's blur runs before the reverted text renders, so the blur it causes must not save what it reverted.
  const cancelled = useRef(false)
  const id = `role-rules-${role}`
  const save = (next: string) => {
    field.saving(next)
    const attempt = () => saveRoleRules(role, next, scope).then(() => {
      setUnsaved(false)
      field.saved()
    })
    void attempt().catch((error: Error) => {
      setUnsaved(true)
      notSaved("Your rules weren't saved", { error }, { retry: attempt, kept: true })
    })
  }
  const commit = () => {
    if (cancelled.current) {
      cancelled.current = false
      return
    }
    // Newer rules came while they wrote: they choose on the line under the field, and leaving it saves neither.
    if (!field.edited || field.newer !== undefined) return
    const next = text.trim()
    if (next === saved) {
      field.saved()
      return
    }
    save(next)
  }
  const keys = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Escape") {
      cancelled.current = true
      field.reset()
      setUnsaved(false)
      event.currentTarget.blur()
    }
  }
  const shown = roleRulesPreview(role, { ...policy, [role]: text.trim() || undefined }, target).join("\n")
  return (
    <div className="flex flex-col gap-3" data-role-rules={role}>
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor={id} className="text-ui font-medium">{roleLabel(role)}</label>
          {saved && at ? <span className="text-label text-faint">changed {copyAge(at)}</span> : null}
          {saved && !field.edited ? <Action className="ml-auto" size="xs" tone="quiet" onClick={() => void forget()}>Forget</Action> : null}
        </div>
        <p className="mt-0.5 text-label text-muted-foreground">{description}</p>
      </div>
      <textarea
        id={id}
        data-takes-escape
        value={text}
        rows={2}
        maxLength={ROLE_RULES_CHARS}
        placeholder={placeholder}
        onChange={(event) => field.change(event.target.value)}
        onBlur={commit}
        onKeyDown={keys}
        aria-describedby={field.newer !== undefined ? `${id}-newer` : unsaved ? `${id}-unsaved` : undefined}
        className={cn(FIELD, "h-auto min-h-14 max-h-60 resize-none py-2.5 leading-snug [field-sizing:content]")}
      />
      {field.newer !== undefined ? (
        <NewerWords
          id={`${id}-newer`}
          marker={{ "data-role-newer": role }}
          newer={field.newer}
          keep={() => {
            field.keepMine()
            save(text.trim())
          }}
          take={() => {
            field.reset()
            setUnsaved(false)
          }}
        />
      ) : unsaved ? (
        <p id={`${id}-unsaved`} data-role-unsaved={role} className="-mt-1.5 text-label text-caution">
          Not saved yet. Leave the field to try again, or press Escape for what's saved.
        </p>
      ) : null}
      {shown ? (
        <div className="flex flex-col gap-1.5">
          <button
            type="button"
            aria-expanded={preview}
            aria-controls={`${id}-preview`}
            onClick={() => setPreview((open) => !open)}
            className="pressable ml-auto flex h-7 items-center gap-1 px-2 text-label text-faint transition-colors duration-150 hover:text-muted-foreground"
          >
            What {ROLE_READERS[role]} reads
            <ChevronDownIcon className={cn("size-3 transition-transform duration-150", preview && "rotate-180")} />
          </button>
          {preview ? (
            <div id={`${id}-preview`} data-role-preview={role} className="flex flex-col gap-1.5 bg-shell/55 px-3 py-2.5">
              <span className="text-label text-faint tabular">{roughTokens(shown)}</span>
              <pre className="font-mono text-label leading-relaxed whitespace-pre-wrap text-muted-foreground">{shown}</pre>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
