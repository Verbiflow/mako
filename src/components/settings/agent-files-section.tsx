import { NativeAuthoringSection } from "./native-authoring-section"
import { SkillsSection } from "./skills-section"

/**
 * Settings › Skills and hooks: what each agent reads from its own files, edited where they live. Skills, copied
 * between agents; then each agent's hooks and commands. They were two pages.
 */
export function AgentFilesSection() {
  return (
    <div className="flex flex-col gap-10">
      <section className="flex flex-col gap-3" aria-label="Skills">
        <h3 className="text-ui font-medium">Skills</h3>
        <SkillsSection />
      </section>
      <section id="hooks-and-commands" className="flex scroll-mt-9 flex-col gap-3" aria-label="Hooks and commands">
        <h3 className="text-ui font-medium">Hooks and commands</h3>
        <NativeAuthoringSection />
      </section>
    </div>
  )
}
