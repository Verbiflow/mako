import { useRef, useState, type FormEvent } from "react"
import type { VariablesProvide } from "@mako/host/contracts/agent-asks"
import { VARIABLE_VALUE_MAX, variableValueProblem } from "@mako/host/contracts/project-variables"
import { provideVariables } from "@/state/project-variables"

/**
 * The values an agent asked for (`variables` ask), typed on the phone or in a browser: a secure field each, then
 * Provide, which writes each straight to the account under this browser's own sign-in (`setVariablesWriter`), sealed
 * there as Settings' are, and only then answers the ask; or Not now, which tells the agent plainly so it goes on without
 * them. A value lives in this card until Provide sends it, and is cleared as it goes.
 */
export function WebVariablesFields({ provide, allow, keep, onAnswer }: { provide: VariablesProvide; allow: string; keep: string; onAnswer: (allow: boolean) => Promise<boolean> }) {
  const [values, setValues] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const sending = useRef(false)
  const ready = provide.names.every((name) => values[name] && variableValueProblem(values[name]) === undefined)
  const answer = async (allowed: boolean) => {
    if (sending.current) return
    sending.current = true
    setBusy(true)
    const typed = values
    setValues({})
    const landed = allowed ? (await provideVariables(provide, typed)) && (await onAnswer(true)) : await onAnswer(false)
    if (!landed) {
      sending.current = false
      setBusy(false)
    }
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (ready) void answer(true)
  }
  return (
    <form data-variables-ask={provide.names.join(",")} aria-busy={busy || undefined} className="flex flex-col gap-2" onSubmit={submit}>
      {provide.names.map((name, index) => (
        <label key={name} className="flex min-w-0 flex-col gap-1">
          <span className="truncate font-mono text-label text-muted-foreground">{name}</span>
          <input
            type="password"
            // The first field takes the keyboard on a laptop; a phone opens it on a tap, not over the transcript.
            autoFocus={index === 0 && matchMedia("(pointer: fine)").matches}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            maxLength={VARIABLE_VALUE_MAX}
            aria-label={`Value of ${name}`}
            placeholder="Value"
            data-variable={name}
            disabled={busy}
            value={values[name] ?? ""}
            onChange={(event) => setValues((typed) => ({ ...typed, [name]: event.target.value }))}
            className="web-ask-input font-mono"
          />
        </label>
      ))}
      <div className="web-ask-actions">
        <button type="button" data-agent-answer="keep" disabled={busy} onClick={() => void answer(false)} className="web-ask-dismiss">
          {keep}
        </button>
        <button type="submit" data-agent-answer="allow" data-primary disabled={busy || !ready} className="web-ask-send">
          {busy ? "Saving…" : allow}
        </button>
      </div>
    </form>
  )
}
