import { useEffect } from "react"
import { Action, ListCard, SettingRow, Toggle } from "@/components/ui/kit"
import { nameThreads, refreshCommitModel, useCommitModelSettings } from "@/state/commit-model"
import { conversationSettings, useConversationSettings } from "@/state/conversation-settings"
import { togglePref, usePrefs } from "@/state/prefs"
import { keepAwake, keepAwakeWarning, useKeepAwake } from "@/state/keep-awake"
import { KEEP_AWAKE_BATTERY_FLOOR } from "@mako/host/contracts/keep-awake"
import { localWords } from "@mako/protocol/computer-words"

export function ConversationSection() {
  const showThinking = usePrefs((prefs) => prefs.showThinking)
  const steerOnEnter = usePrefs((prefs) => prefs.steerOnEnter)
  const settings = useConversationSettings((store) => store.settings)
  useEffect(() => {
    void conversationSettings.load()
  }, [])
  const continueAfterRestart = settings?.continueAfterRestart ?? true
  const awake = useKeepAwake((store) => store.state)
  useEffect(() => {
    void keepAwake.load()
  }, [])
  const awakeOn = awake?.settings.on ?? false
  const awakeLid = awake?.settings.lidClosed ?? false
  const awakeOff = !awake || awake.unavailable !== undefined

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
      <SettingRow
        title="Continue interrupted turns after Mako restarts"
        description="After a restart, Mako checks what finished and picks up the remaining work. Stops stay stopped. At most three automatic continuations in five minutes"
      >
        <Toggle
          label="Continue interrupted turns after Mako restarts"
          on={continueAfterRestart}
          disabled={!settings}
          onChange={() => void conversationSettings.set({ continueAfterRestart: !continueAfterRestart })}
        />
      </SettingRow>
      <SettingRow
        title={localWords("Keep this Mac awake while agents work")}
        warning={keepAwakeWarning(awake?.hold)}
        description={awake?.unavailable ?? localWords(`Holds off idle sleep while an agent here works or runs a command, not while it waits on you. ${awakeLid ? "" : "Closing the lid still sleeps it. "}Below ${KEEP_AWAKE_BATTERY_FLOOR}% battery, Mako lets the Mac sleep and says so`)}
      >
        <Toggle
          label={localWords("Keep this Mac awake while agents work")}
          on={awakeOn && !awakeOff}
          disabled={awakeOff}
          onChange={() => void keepAwake.set({ on: !awakeOn })}
        />
      </SettingRow>
      <SettingRow
        title="Try to stay awake with the lid closed"
        description="Asks macOS to stay awake, on power only, and it may not. Off, closing the lid sleeps the Mac as usual"
      >
        <Toggle
          label="Try to stay awake with the lid closed"
          on={awakeOn && awakeLid && !awakeOff}
          disabled={awakeOff || !awakeOn}
          onChange={() => void keepAwake.set({ lidClosed: !awakeLid })}
        />
      </SettingRow>
      <ThreadTitlesRow />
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
        <Action tone="outline" size="sm" onClick={() => window.dispatchEvent(new CustomEvent("mako:settings", { detail: "git#commit-messages" }))}>
          Add a key
        </Action>
      )}
    </SettingRow>
  )
}
