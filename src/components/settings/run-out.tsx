import { useEffect } from "react"
import { notSaved } from "@/lib/quiet-retry"
import { Segmented } from "@/components/ui/kit"
import { chooseRunOut, loadFinDefaults, useFinDefaults } from "@/state/fin-defaults"
import { RUN_OUT_OPTIONS, RUN_OUT_TITLE, runOutWords } from "@/lib/run-out-words"

/**
 * Settings › Models, under Your models: when a harness's plan runs out mid-work, for every Thread, Apex and Fin
 * (`RunOut`). "The next" is the next harness in the list above it. A setting, never a question: continue applies until
 * the person picks another here; the web's Models page has the same control.
 */
export function RunOutRow() {
  useEffect(() => {
    void loadFinDefaults()
  }, [])
  const reading = useFinDefaults((state) => state.reading)
  const choice = reading?.onRunOut
  return (
    <div data-run-out={choice} data-setting-row="run-out" title={choice ? runOutWords(choice) : undefined} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-1">
      <span className="text-ui text-muted-foreground">{RUN_OUT_TITLE}</span>
      <Segmented
        label={RUN_OUT_TITLE}
        value={choice}
        options={RUN_OUT_OPTIONS}
        disabled={!reading}
        onChange={(next) => {
          const save = () => chooseRunOut(next)
          void save().catch((error: Error) => notSaved("That choice wasn't saved", { error }, { retry: save }))
        }}
      />
    </div>
  )
}
