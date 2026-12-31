import { useState } from "react"
import { CheckIcon } from "lucide-react"
import { toast } from "sonner"
import { MenuItem, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger } from "@/components/ui/menu"
import { useAcp } from "@/state/acp"
import { usePreferenceScope } from "@/state/preference"
import { saveModelGrant } from "@/state/model-grant"
import { useThreadAccount } from "@/state/thread-account"
import type { ComposerSettingsView } from "./use-composer-settings"

export function ModelGrantMenu({ view }: { view: ComposerSettingsView }) {
  const { conversation, elsewhere, unavailable } = useThreadAccount(view.target.harness)
  const { localScope } = usePreferenceScope()
  const binding = useAcp(state => conversation && state.conversations[conversation]?.control?.activeBindingId)
  const grant = useAcp(state => conversation ? state.conversations[conversation]?.control?.modelGrant : undefined)
  if (!conversation || !binding || elsewhere || !localScope || localScope === "local" || (unavailable && !grant)) return null
  const models = view.profile?.models.filter(model => !model.unavailable && !model.variants?.length && (!model.launchId || model.launchId === model.id)) ?? []
  if (!grant && !models.length) return null
  return (
    <MenuSub>
      <MenuSubTrigger>Agent model choices{grant ? ` · ${grant.models.length} allowed` : ""}</MenuSubTrigger>
      <MenuSubContent className="w-72">
        <ModelChoices key={JSON.stringify([localScope, conversation, binding, grant?.id])} models={models} allowed={grant?.models}
          save={choices => saveModelGrant(conversation, localScope, binding, grant?.id ?? null, choices)} />
      </MenuSubContent>
    </MenuSub>
  )
}

function ModelChoices({ models, allowed, save }: {
  models: { id: string; label: string }[]
  allowed?: string[]
  save(choices: string[]): Promise<void>
}) {
  const [choices, setChoices] = useState(allowed ?? [])
  const apply = (ids: string[]) => {
    void save(ids).catch((error: Error) => toast.error("Check model choices in this Thread", { description: error.message }))
  }
  return (
    <>
      <p className="px-2 py-1.5 text-label text-muted-foreground">Allow this agent to switch between selected models without asking. Costs may vary. Stop or send with your own model to end permission.</p>
      <div className="max-h-56 overflow-y-auto">
        {models.map(({ id, label }) => (
          <MenuItem key={id} role="menuitemcheckbox" aria-checked={choices.includes(id)} title={id}
            onSelect={event => {
              event.preventDefault()
              setChoices(previous => previous.includes(id) ? previous.filter(model => model !== id) : [...previous, id])
            }}>
            <span className="min-w-0 flex-1 truncate">{label}</span>
            {choices.includes(id) && <CheckIcon className="size-3.5" />}
          </MenuItem>
        ))}
      </div>
      <MenuSeparator />
      <MenuItem disabled={!choices.length || choices.some(id => !models.some(model => model.id === id))}
        onSelect={() => apply(choices)}>Allow in this Thread</MenuItem>
      {allowed && <MenuItem onSelect={() => apply([])}>Revoke permission</MenuItem>}
    </>
  )
}
