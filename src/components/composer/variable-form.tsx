import { useLayoutEffect, useRef, useState, type FormEvent, type ComponentType } from "react"
import type { VariablesProvide } from "@mako/host/contracts/agent-asks"
import { answerVariables, projectVariablesStore, useProjectVariables, variablesReady } from "@/state/project-variables"

export interface VariableCard {
  provide: VariablesProvide
  allow: string
  keep: string
  said?: readonly (string | undefined)[]
  onAnswer: (allow: boolean) => Promise<boolean>
}

export interface VariableFields extends VariableCard {
  values: Record<string, string>
  change: (name: string, value: string) => void
  ready: boolean
  busy: boolean
  submit: (event?: FormEvent) => void
  decline: () => void
}

type VariableFormProps = VariableCard & { fields: ComponentType<VariableFields> }

/** The card is keyed by the ask. Replace its fields too when the sign-in or destination changes. */
export function VariableForm(props: VariableFormProps) {
  const session = useProjectVariables((state) => state.session)
  return <Draft key={JSON.stringify([session, props.provide])} {...props} session={session} />
}

function Draft({ session, fields: Fields, ...card }: VariableFormProps & { session: number }) {
  const { provide, onAnswer } = card
  const [values, setValues] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const sending = useRef(false)
  const mounted = useRef(false)
  useLayoutEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const active = () => mounted.current && session === projectVariablesStore.get().session
  const ready = variablesReady(provide.names, values)
  const answer = async (allowed: boolean) => {
    if (sending.current || !active()) return
    sending.current = true
    setBusy(true)
    setValues({})
    const landed = await answerVariables(provide, values, allowed, onAnswer, active)
    if (!landed && active()) {
      sending.current = false
      setBusy(false)
    }
  }
  const submit = (event?: FormEvent) => {
    event?.preventDefault()
    if (ready) void answer(true)
  }
  return (
    <Fields
      {...card}
      values={values}
      busy={busy}
      ready={ready}
      change={(name, value) => setValues((typed) => ({ ...typed, [name]: value }))}
      submit={submit}
      decline={() => void answer(false)}
    />
  )
}
