import { NativeAuthoringSection } from "./native-authoring-section"
import { SkillsSection } from "./skills-section"
import { SettingRow, Toggle } from "@/components/ui/kit"
import { setPref, usePrefs } from "@/state/prefs"

/**
 * Settings › Skills and hooks: what each agent reads from its own files, edited where they live. Skills, copied
 * between agents; then each agent's hooks and commands. They were two pages.
 */
export function AgentFilesSection() {
  const addTools = usePrefs((state) => state.agentsAddTools)
  const editHooks = usePrefs((state) => state.agentsEditHooks)
  return (
    <div className="flex flex-col gap-10">
      <section className="flex flex-col gap-3" aria-label="Skills">
        <h3 className="text-ui font-medium">Skills</h3>
        <SettingRow title="Agents may add skills" description="Off: an agent's new or changed skill for this project or for you waits in the Inbox for your approval. A Thread's own skills never ask, and a run of removals always waits for you.">
          <Toggle label="Agents may add skills" on={addTools} onChange={() => setPref("agentsAddTools", !addTools)} />
        </SettingRow>
        <SkillsSection />
      </section>
      <section id="hooks-and-commands" className="flex scroll-mt-9 flex-col gap-3" aria-label="Hooks and commands">
        <h3 className="text-ui font-medium">Hooks and commands</h3>
        <SettingRow title="Agents may change hooks" description="Off: an agent's new, changed or removed hook in this project's files or your settings waits in the Inbox, with the change to the file, for your approval. A run of removals always waits for you.">
          <Toggle label="Agents may change hooks" on={editHooks} onChange={() => setPref("agentsEditHooks", !editHooks)} />
        </SettingRow>
        <NativeAuthoringSection />
      </section>
    </div>
  )
}
