import { useEffect } from "react"
import { Action, ListCard, Segmented, SettingRow, Toggle } from "@/components/ui/kit"
import { nameThreads, refreshCommitModel, suggestPrompts, useCommitModelSettings } from "@/state/commit-model"
import { togglePref, usePrefs } from "@/state/prefs"
import { keepAwake, keepAwakeWarning, useKeepAwake } from "@/state/keep-awake"
import { KEEP_AWAKE_BATTERY_FLOOR } from "@mako/host/contracts/keep-awake"
import { localWords } from "@mako/protocol/computer-words"
import { FIN_WORD } from "@mako/host/contracts/agents"
import { openSettings } from "@/lib/open-settings"

/** While agents work, the Mac: left to sleep as usual, kept awake, or kept awake with its lid closed too. */
type Awake = "sleep" | "awake" | "lid"

/** Settings › General's conversation rows: how Enter behaves mid-turn, the Mac awake while agents work, titles and suggestions. */
export function ConversationSection() {
  const steerOnEnter = usePrefs((prefs) => prefs.steerOnEnter)
  const awake = useKeepAwake((store) => store.state)
  useEffect(() => {
    void keepAwake.load()
  }, [])
  const awakeOn = awake?.settings.on ?? false
  const awakeLid = awake?.settings.lidClosed ?? false
  const awakeOff = !awake || awake.unavailable !== undefined
  const awakeValue: Awake | undefined = awakeOff ? undefined : !awakeOn ? "sleep" : awakeLid ? "lid" : "awake"

  return (
    <ListCard>
      <SettingRow
        title="Enter steers a running turn"
        description="Off makes Enter queue behind the turn; Cmd+Enter always does the other. Agents that cannot take a message mid-turn queue either way"
      >
        <Toggle
          label="Enter steers a running turn"
          on={steerOnEnter}
          onChange={() => togglePref("steerOnEnter")}
        />
      </SettingRow>
      {/* Keeping the Mac awake and keeping it awake with the lid closed were two switches; one is a choice of three. */}
      <SettingRow
        title={localWords("This Mac while agents work")}
        anchor="keep-awake"
        warning={keepAwakeWarning(awake?.hold)}
        description={awake?.unavailable ?? localWords(`Awake holds off idle sleep while an agent here works or runs a command, not while it waits on you, and closing the lid still sleeps it. Lid closed too asks macOS to stay awake on power with the lid closed, and it may not. Below ${KEEP_AWAKE_BATTERY_FLOOR}% battery, Mako lets the Mac sleep and says so`)}
      >
        <Segmented<Awake>
          label={localWords("This Mac while agents work")}
          value={awakeValue}
          disabled={awakeOff}
          options={[
            { value: "sleep", label: "Sleeps" },
            { value: "awake", label: "Awake" },
            { value: "lid", label: "Lid closed too" },
          ]}
          onChange={(next) => void keepAwake.set({ on: next !== "sleep", lidClosed: next === "lid" })}
        />
      </SettingRow>
      <ThreadTitlesRow />
      <PromptSuggestionsRow />
    </ListCard>
  )
}

/** Settings › Appearance's conversation rows: how much of a turn's working the transcript shows. */
export function ConversationDisplay() {
  const showThinking = usePrefs((prefs) => prefs.showThinking)
  const denseTools = usePrefs((prefs) => prefs.denseTools)
  return (
    <ListCard>
      <SettingRow
        title="Show reasoning"
        description="Collapsed by default; this hides it entirely"
      >
        <Toggle
          label="Show reasoning"
          on={showThinking}
          onChange={() => togglePref("showThinking")}
        />
      </SettingRow>
      <SettingRow
        title="Compact tool calls"
        description="An opened tool call shows a short scroll of its output instead of a tall one, so a long command doesn't push the conversation away"
      >
        <Toggle
          label="Compact tool calls"
          on={denseTools}
          onChange={() => togglePref("denseTools")}
        />
      </SettingRow>
    </ListCard>
  )
}

/**
 * Whether Threads are titled by the API key that writes commit messages. Off until the person turns it on: a title
 * sends a Thread's first message to the key's provider, which need not be the one its agent talks to, so the row says
 * where it goes. With no key, the row offers the place to add one.
 */
function ThreadTitlesRow() {
  const { settings } = useCommitModelSettings()
  useEffect(() => {
    void refreshCommitModel()
  }, [])
  const key = settings?.work?.commit.resolved
  const on = settings?.work?.titles === true
  return (
    <SettingRow
      title="Title Threads"
      description={key
        ? `Sends a Thread's first message and the start of its answer to ${key.via}, once, for a short title. Only for a Thread its agent hasn't named. Your agents' subscriptions aren't used.`
        : "Uses the API key that writes commit messages. Until there is one, a Thread keeps the title its agent gave it, or the start of your first message."}
    >
      {key ? (
        <Toggle label="Title Threads" on={on} onChange={() => void nameThreads(!on)} />
      ) : (
        <Action tone="tonal" size="sm" onClick={() => openSettings("git#commit-messages")}>
          Add a key
        </Action>
      )}
    </SettingRow>
  )
}

/**
 * Whether a Thread's empty composer suggests the next prompt once a turn the person sent finishes. On until the person
 * turns it off: Claude Code and Codex suggest their own on the person's plan, and only a harness without one sends
 * anything to the commit-message key, a turn at a time and only while the Thread is on screen, which the row says.
 */
function PromptSuggestionsRow() {
  const { settings } = useCommitModelSettings()
  const key = settings?.work?.commit.resolved
  const on = settings?.work?.suggestions !== false
  return (
    <SettingRow
      title="Suggest the next prompt"
      description={key
        ? `After a turn you sent finishes, the empty message box offers a next prompt; Tab takes it. Claude Code and Codex suggest their own. For other agents, your last message and the end of the answer go to ${key.via}, once a turn, while the Thread is on screen. Never for ${FIN_WORD}s.`
        : `After a turn you sent finishes, the empty message box offers a next prompt; Tab takes it. Claude Code and Codex suggest their own; other agents need the API key that writes commit messages. Never for ${FIN_WORD}s.`}
    >
      <Toggle label="Suggest the next prompt" on={on} onChange={() => void suggestPrompts(!on)} />
    </SettingRow>
  )
}
