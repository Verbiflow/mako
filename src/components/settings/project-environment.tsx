import { PROJECT_ENVIRONMENT_PART } from "@/state/project-settings"
import { VariablesPart } from "./project-variables"
import { EnvironmentSetupPart } from "./project-environment-setup"

/**
 * A project's environment, in Settings › Projects & Git: the variables its Threads get, wherever they run, and how each
 * machine is set up for it. One section, so the two read as what a Thread starts with.
 */
export function EnvironmentSection({ root }: { root: string }) {
  return (
    <section id={PROJECT_ENVIRONMENT_PART} className="flex scroll-mt-9 flex-col gap-4" data-project-part="Environment">
      <h3 className="text-ui font-medium">Environment</h3>
      <VariablesPart root={root} />
      <EnvironmentSetupPart root={root} />
    </section>
  )
}
