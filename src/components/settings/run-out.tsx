import { notSaved } from "@/lib/quiet-retry"
import { ListCard, Segmented, SettingRow } from "@/components/ui/kit"
import { chooseRunOut, useFinDefaults } from "@/state/fin-defaults"
import { RUN_OUT_OPTIONS, RUN_OUT_TITLE, runOutWords } from "@/lib/run-out-words"

/**
 * Settings › Fins: when a harness's plan runs out mid-work, for every Thread, Apex and Fin (`RunOut`). The one place
 * to change it after the onboarding question; the web's Fins page has the same row.
 */
export function RunOutRow() {
  const reading = useFinDefaults((state) => state.reading)
  const choice = reading?.onRunOut
  return (
    <section data-run-out={choice} className="flex flex-col gap-3">
      <ListCard>
        <SettingRow title={RUN_OUT_TITLE} description={runOutWords(choice ?? "continue")}>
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
        </SettingRow>
      </ListCard>
    </section>
  )
}
