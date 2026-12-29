import { NativeAuthoringSection } from "./native-authoring-section"
import { SkillsSection } from "./skills-section"
import { SettingRow, Toggle } from "@/components/ui/kit"
import { setPref, usePrefs } from "@/state/prefs"

/**
 * Settings › Skills & hooks: what each agent reads from its own files, edited where they live. Skills, copied
 * between agents; then each agent's hooks and commands. They were two pages.
 */
export function AgentFilesSection() {
  const addTools = usePrefs((state) => state.agentsAddTools)
  const editHooks = usePrefs((state) => state.agentsEditHooks)
  return (
    <div className="flex flex-col gap-10">
      <section className="flex flex-col gap-3" aria-label="Skills">
        <p className="text-ui leading-relaxed text-muted-foreground">
          Skills are reusable instructions for a task. Type <code className="font-mono">$</code> in a message to choose one.
          Mako includes the instructions even if the agent doesn’t have a local copy.
        </p>
        <SettingRow title="Agents may add skills" description="When off, you review additions and edits for you or this project in the Inbox. Thread-only skills need no approval. Bulk removals always do.">
          <Toggle label="Agents may add skills" on={addTools} onChange={() => setPref("agentsAddTools", !addTools)} />
        </SettingRow>
        <SkillsSection />
      </section>
      <section id="hooks-and-commands" className="flex scroll-mt-9 flex-col gap-3" aria-label="Hooks and commands">
        <h3 className="text-ui font-medium">Hooks and commands</h3>
        <SettingRow title="Agents may change hooks" description="Hooks run commands on events. When off, you review changes to your hooks and project hooks in the Inbox. Bulk removals always need approval.">
          <Toggle label="Agents may change hooks" on={editHooks} onChange={() => setPref("agentsEditHooks", !editHooks)} />
        </SettingRow>
        <NativeAuthoringSection />
      </section>
    </div>
  )
}
