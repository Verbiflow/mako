import { useEffect, useRef, useState, type FormEvent } from "react"
import { KeyRoundIcon } from "lucide-react"
import type { VariablesProvide } from "@mako/host/contracts/agent-asks"
import { VARIABLE_VALUE_MAX, variableValueProblem } from "@mako/host/contracts/project-variables"
import { serverSecretsDetail, serverSignInDetail, variablesDetail } from "@mako/host/contracts/variables-ask-words"
import { AskChoice, AskSend } from "@/components/composer/ask-stepper"
import { Field } from "@/components/ui/kit"
import { provideVariables, readProjectVariables, signInServer, useProjectVariables } from "@/state/project-variables"
import { localWords } from "@mako/protocol/computer-words"

/**
 * The answers to an agent's `variables` ask, wherever it's drawn (over the composer, in the Inbox, a Fin's ask under its
 * Apex): one secure field per name, then Provide, which writes each value as Settings › Projects › Environment does and
 * only then answers the ask, or Not now. A value lives in this card until Provide sends it, and is cleared as it goes.
 */
export function VariablesAsk({ provide, allow, keep, onAnswer, said = [] }: { provide: VariablesProvide; allow: string; keep: string; onAnswer: (allow: boolean) => Promise<boolean>; said?: readonly (string | undefined)[] }) {
  const [values, setValues] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  // ⌘↩ reaches the field and the Inbox's own chord alike: one answer goes.
  const sending = useRef(false)
  // A server's values aren't the project's, and a cloud machine's folder isn't this Mac's: nothing of its variables to read.
  const local = !provide.server && !provide.machine
  const here = useProjectVariables((state) => (local ? state.byFolder[provide.cwd]?.here : undefined))
  useEffect(() => {
    if (local) void readProjectVariables(provide.cwd)
  }, [provide.cwd, local])
  if (provide.signIn && provide.server) return <SignInAsk provide={provide} keep={keep} onAnswer={onAnswer} said={said} />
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
  const submit = (event?: FormEvent) => {
    event?.preventDefault()
    if (ready) void answer(true)
  }
  return (
    <form data-variables-ask={provide.names.join(",")} aria-busy={busy || undefined} className="flex w-full min-w-0 flex-col gap-1.5" onSubmit={submit} onClick={(event) => event.stopPropagation()}>
      {[...said, provide.server ? serverSecretsDetail(provide.server, provide.names) : variablesDetail(provide.names)].filter(Boolean).map((words) => (
        <p key={words} className="max-w-prose text-label text-muted-foreground">{words}</p>
      ))}
      {provide.names.map((name, index) => (
        <label key={name} className="flex min-w-0 items-center gap-2">
          <KeyRoundIcon aria-hidden className="size-3.5 shrink-0 text-faint" />
          <span className="w-40 shrink-0 truncate font-mono text-label text-muted-foreground">{name}</span>
          <Field
            type="password"
            autoFocus={index === 0}
            autoComplete="off"
            spellCheck={false}
            maxLength={VARIABLE_VALUE_MAX}
            aria-label={`Value of ${name}`}
            placeholder="Value"
            data-variable={name}
            disabled={busy}
            className="min-w-0 flex-1 font-mono"
            value={values[name] ?? ""}
            onChange={(event) => setValues((typed) => ({ ...typed, [name]: event.target.value }))}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) submit()
            }}
          />
        </label>
      ))}
      {here === false ? <p className="max-w-prose text-label text-muted-foreground">{localWords("This Mac's Threads of the project get its variables from then on, as its switch in Settings › Projects › Environment does.")}</p> : null}
      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
        <AskSend label={allow} ready={ready} busy={busy} onSend={submit} />
        <AskChoice n={2} data-agent-answer="keep" disabled={busy} onClick={() => void answer(false)}>
          {keep}
        </AskChoice>
      </div>
    </form>
  )
}

/**
 * An MCP server that needs the person to sign in: one button, which opens their default browser on its authorization
 * page (the host's flow, never an agent's), and answers the ask once the sign-in finished there; or Not now.
 */
function SignInAsk({ provide, keep, onAnswer, said }: { provide: VariablesProvide; keep: string; onAnswer: (allow: boolean) => Promise<boolean>; said: readonly (string | undefined)[] }) {
  const [busy, setBusy] = useState(false)
  const answer = async (signIn: boolean) => {
    setBusy(true)
    const landed = signIn ? (await signInServer(provide)) && (await onAnswer(true)) : await onAnswer(false)
    if (!landed) setBusy(false)
  }
  return (
    <div data-variables-ask={provide.server} data-sign-in aria-busy={busy || undefined} className="flex w-full min-w-0 flex-col gap-1.5" onClick={(event) => event.stopPropagation()}>
      {[...said, serverSignInDetail(provide.server ?? "")].filter(Boolean).map((words) => (
        <p key={words} className="max-w-prose text-label text-muted-foreground">{words}</p>
      ))}
      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
        <AskSend label={busy ? "Waiting for the browser…" : `Sign in to ${provide.server}`} ready={!busy} busy={busy} onSend={() => void answer(true)} />
        <AskChoice n={2} data-agent-answer="keep" disabled={busy} onClick={() => void answer(false)}>
          {keep}
        </AskChoice>
      </div>
    </div>
  )
}
