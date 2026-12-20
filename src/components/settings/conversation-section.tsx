import { useEffect } from "react"
import { ListCard, Segmented, SettingRow, Toggle } from "@/components/ui/kit"
import { nameThreads, refreshCommitModel, suggestPrompts, useCommitModelSettings } from "@/state/commit-model"
import { setPref, togglePref, usePrefs } from "@/state/prefs"
import { keepAwake, keepAwakeWarning, useKeepAwake } from "@/state/keep-awake"
import { KEEP_AWAKE_BATTERY_FLOOR } from "@mako/host/contracts/keep-awake"
import { localWords } from "@mako/protocol/computer-words"
import { FIN_WORD } from "@mako/host/contracts/agents"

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
  const chatStyle = usePrefs((prefs) => prefs.chatStyle)
  return (
    <ListCard>
      <SettingRow
        title="Chat style"
        description={
          chatStyle === "console"
            ? "A terminal log: one monospaced face, a glyph for each line, every step of work one line. On a computer; a phone keeps Reader."
            : "Answers set for reading, with the work folded under each one."
        }
      >
        <Segmented
          label="Chat style"
          value={chatStyle}
          options={[
            { value: "reader", label: "Reader" },
            { value: "console", label: "Console" },
          ]}
          onChange={(value) => setPref("chatStyle", value)}
        />
      </SettingRow>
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
 * Where a title and a suggestion go, said once for both rows: the one rule they share (`OneShotRoutes`). A short call
 * to the Thread's own agent on the person's sign-in, else another agent they're signed into, else their API key;
 * never a provider they haven't signed into or connected.
 */
const WHERE_IT_GOES = "It goes as one short call, kept nowhere, to the Thread's own agent on your sign-in; an agent without such a call borrows another you're signed into, then your API key. Never a provider you haven't signed into."

/** Whether Threads get a generated title. On until the person turns it off; the row says where the first message goes. */
function ThreadTitlesRow() {
  const { settings } = useCommitModelSettings()
  useEffect(() => {
    void refreshCommitModel()
  }, [])
  const on = settings?.work?.titles !== false
  return (
    <SettingRow
      title="Title Threads"
      description={`Names a Thread from your first message as you send it, unless its agent names it. ${WHERE_IT_GOES} Regenerate it from the Thread's menu.`}
    >
      <Toggle label="Title Threads" on={on} onChange={() => void nameThreads(!on)} />
    </SettingRow>
  )
}

/**
 * Whether a Thread's empty composer suggests the next prompt once a turn the person sent finishes. On until the person
 * turns it off: Claude Code and Codex suggest their own, and for other agents a one-shot call goes where a title does,
 * a turn at a time and only while the Thread is on screen, which the row says.
 */
function PromptSuggestionsRow() {
  const { settings } = useCommitModelSettings()
  const on = settings?.work?.suggestions !== false
  return (
    <SettingRow
      title="Suggest the next prompt"
      description={`After a turn you sent finishes, the empty message box offers a next prompt; Tab takes it. Claude Code and Codex suggest their own. For other agents, your last message and the end of the answer are sent once a turn, while the Thread is on screen. ${WHERE_IT_GOES} Never for ${FIN_WORD}s.`}
    >
      <Toggle label="Suggest the next prompt" on={on} onChange={() => void suggestPrompts(!on)} />
    </SettingRow>
  )
}
