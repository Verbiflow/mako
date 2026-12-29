import { CheckIcon } from "lucide-react"
import { useEffect, useState } from "react"
import { Action, Eyebrow, ListCard, SettingRow, Toggle } from "@/components/ui/kit"
import { personNow } from "@/state/screen-origin"
import { openAutomations } from "@/state/automations-view"
import { playFeedback } from "@/state/feedback"
import { noticeRouteWords } from "@/lib/notice-route-words"
import { cloudAccount, useCloudAccount } from "@/state/cloud-account"
import {
  openNotificationSettings,
  refreshNoticeRoute,
  refreshNotificationPermission,
  requestNotificationPermission,
  sendTestBanner,
  useNotifications,
} from "@/state/notifications"
import { setPref, togglePref, usePrefs } from "@/state/prefs"

/**
 * Notifications: when Mako reaches you outside the window, and what counts.
 *
 * The policy is stated where the user meets it — banners only while Mako is
 * in the background, a toast when a different thread finishes in front of
 * you, nothing for the thread you are watching — because "it notified me
 * while the app was open" is otherwise filed as a bug.
 */
export function NotificationsSection() {
  const desktop = usePrefs((prefs) => prefs.notifyDesktop)
  const ready = usePrefs((prefs) => prefs.notifyReady)
  const ask = usePrefs((prefs) => prefs.notifyAsk)
  const failed = usePrefs((prefs) => prefs.notifyFailed)
  const badge = usePrefs((prefs) => prefs.badgeCount)
  const sound = usePrefs((prefs) => prefs.soundEnabled)
  const volume = usePrefs((prefs) => prefs.soundVolume)
  const permission = useNotifications((state) => state.permission)
  const route = useNotifications((state) => state.route)
  const signingIn = useCloudAccount((state) => state.busy === "sign-in")

  // The user may flip the switch in System Settings and come back: re-read
  // the platform's answer whenever the window regains focus. Where asks go
  // turns on how long the Mac has been idle too, so it's read each half minute.
  useEffect(() => {
    const refresh = () => {
      void refreshNotificationPermission()
      void refreshNoticeRoute()
    }
    refresh()
    window.addEventListener("focus", refresh)
    const every = window.setInterval(() => void refreshNoticeRoute(), 30_000)
    return () => {
      window.removeEventListener("focus", refresh)
      window.clearInterval(every)
    }
  }, [])
  const routeWords = route ? noticeRouteWords(route) : undefined
  const routeAction = async () => {
    if (routeWords?.action === "allow") await requestNotificationPermission()
    else if (routeWords?.action === "settings") await openNotificationSettings()
    else if (routeWords?.action === "sign-in") await cloudAccount.signIn()
    await refreshNoticeRoute()
  }

  const enableDesktop = () => {
    const next = !desktop
    setPref("notifyDesktop", next)
    if (next) void requestNotificationPermission()
  }

  const blocked = desktop && permission === "denied"
  // A browser has no settings page to open for a page: its words say where instead.
  const [inBrowser, setInBrowser] = useState(false)
  const [testing, setTesting] = useState(false)
  const allow = async () => {
    if (!(await openNotificationSettings())) setInBrowser(true)
  }
  const test = async () => {
    setTesting(true)
    try {
      await sendTestBanner()
    } finally {
      setTesting(false)
    }
  }
  const testable = desktop && (permission === "granted" || permission === "default" || permission === "denied")

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Eyebrow>Outside the window</Eyebrow>
        <ListCard>
          <SettingRow
            title="Desktop notifications"
            warning={blocked ? "Blocked by the system: banners don't show" : undefined}
            description={
              blocked
                ? undefined
                : permission === "unsigned"
                  ? "A checkout runs unsigned, and macOS refuses its banners. The installed app can notify."
                  : permission === "unsupported"
                    ? "Not available on this desk"
                    : permission === "default" && desktop
                      ? "macOS asks once, on the first banner."
                      : "While Mako is in the background. Click a banner to open its Thread or Inbox."
            }
          >
            <Toggle
              label="Desktop notifications"
              on={desktop}
              disabled={permission === "unsupported" || permission === "unsigned"}
              onChange={enableDesktop}
            />
          </SettingRow>
          {blocked ? (
            <SettingRow
              title="Allow banners"
              description={
                inBrowser
                  ? "Allow notifications for this site in your browser's settings."
                  : "Turn on Allow notifications for Mako, then come back."
              }
            >
              {inBrowser ? null : (
                <Action tone="quiet" data-notification-settings onClick={() => void allow()}>
                  Open System Settings
                </Action>
              )}
            </SettingRow>
          ) : null}
          {routeWords ? (
            <SettingRow title="Where asks go" anchor="where-asks-go" description={routeWords.line}>
              {/* With banners blocked, the row above already opens System Settings: one action, once. */}
              {routeWords.action && !(blocked && routeWords.action === "settings") ? (
                <Action tone="quiet" data-notice-route={routeWords.action} disabled={signingIn} onClick={() => void routeAction()}>
                  {routeWords.action === "allow" ? "Allow banners" : routeWords.action === "settings" ? "Open System Settings" : "Sign in"}
                </Action>
              ) : null}
            </SettingRow>
          ) : null}
          {testable ? (
            <SettingRow title="Test banner" description="One now, to see how it looks and that it arrives">
              <Action data-test-banner disabled={testing} onClick={() => void test()}>
                Send a test banner
              </Action>
            </SettingRow>
          ) : null}
          <SettingRow
            title="Count on the app icon"
            description="Threads with something you have not seen"
          >
            <Toggle
              label="Count on the app icon"
              on={badge}
              onChange={() => togglePref("badgeCount")}
            />
          </SettingRow>
        </ListCard>
      </div>

      <ListCard>
        {/* What reaches you was three switches; it's one row of three, each pressed on or off. */}
        <SettingRow title="Automations" description="Choose delivery in each automation’s editor. Desktop banners follow the settings here.">
          <Action tone="quiet" onClick={() => {
            window.dispatchEvent(new CustomEvent("mako:close-settings"))
            openAutomations(personNow())
          }}>Manage automations</Action>
        </SettingRow>
        <SettingRow title="Tell me when" anchor="tell-me-when" description="A turn finished in a Thread you weren't watching, an approval or a question waiting, a run that failed (only as a banner; its error shows in the Thread)">
          <div role="group" aria-label="Tell me when" className="flex shrink-0 items-center gap-1 max-lg:flex-col max-lg:items-start">
            {([
              ["notifyReady", "An answer is ready", ready],
              ["notifyAsk", "An agent needs me", ask],
              ["notifyFailed", "A run fails", failed],
            ] as const).map(([key, label, on]) => (
              <Action key={key} size="xs" tone="ghost" aria-pressed={on} data-on={on} onClick={() => togglePref(key)} className={on ? undefined : "text-faint"}>
                {on ? <CheckIcon aria-hidden /> : null}
                {label}
              </Action>
            ))}
          </div>
        </SettingRow>
        {/* Interface sounds and their volume were two rows; at nothing, the sounds are off. */}
        <SettingRow
          title="Interface sounds"
          description="A quiet cue when a reply lands in front of you. At nothing, they're off, and desktop banners arrive silently too"
        >
          <div className="flex shrink-0 items-center gap-2">
            <input
              aria-label="Sound volume"
              type="range"
              min="0"
              max="1"
              step="0.05"
              value={sound ? volume : 0}
              className="w-28 accent-foreground"
              onChange={(event) => {
                const next = Number(event.target.value)
                setPref("soundEnabled", next > 0)
                if (next > 0) setPref("soundVolume", next)
              }}
            />
            <Action disabled={!sound} onClick={() => playFeedback("complete")}>
              Preview
            </Action>
          </div>
        </SettingRow>
      </ListCard>
    </div>
  )
}
