# The phone web app, second scan

The first scan (`../../2026-12-19/phone-ux/`) put what needs the person first, and the screen fix
(`../../2026-12-19/phone-screen/`) filled the screen and sat the composer on the keyboard. This scan walks every
screen again and judges each one against the phone apps people already know: Messages, Mail, Linear, Things, and the
ChatGPT and Claude apps. The question for each finding is what it costs someone using Mako one-handed for 30 seconds.

How it was measured:

- **Simulators.** Safari tabs in the iOS 27.2 Simulator, on an iPhone 17 (402 × 874 points) and an iPhone SE (3rd
  generation, 375 × 667), in dark appearance.
- **Account.** A local test stack: a scratch Mac runs real Codex turns against a scripted model, and a second, fake
  Mac named Studio lists a few Threads and then goes quiet.
- **Touch.** Taps, swipes and typing went through XCUITest (simdrive), so they are real touches and the real on-screen
  keyboard.
- **Recordings.** Made with `simctl io recordVideo`.

The pictures are half size. They hold the scratch account's titles and nothing else: two screens that showed the
scratch Mac's home folder or a harness sign-in were left out.

Items 1 to 5 are built on branch `phone-scan`, each with before and after pictures from the simulator.
`scripts/test-phone-reach-ui.mjs` checks all five on the production list at an SE's size.

## What already holds up

- **Sending closes the keyboard.** A message sent at the end of the transcript puts the keyboard away, so the reply
  has the whole screen. This was the T3 study's second recommendation.
- **Edge swipe back keeps your place.** In a Safari tab, swiping from the left edge goes back to the list where it was
  scrolled.
- **The composer sits on the keyboard.** The box rides the keyboard with nothing between them.
- **Needs you answers in one tap.** Allow once, Deny and a question's answers work from the list's first screen.
- **A sleeping Mac is said in the end.** "MacBook Pro is asleep or offline · copy from 5m ago", with "Queue a message
  for when it reconnects" in the box ([after a minute and a half](before/mac-asleep-said-iphone.png)). Finding 5 is
  about the time before it says so.
- **Pull to refresh.** The list has it (`pull.ts`).

## Findings, ranked

### 1. Starting a Thread hides its own text box (built)

**Before.** On New, the keyboard came up and the sheet's text box went off the top of the screen. Only its chips
("MacBook Pro · Choose a project · Default access") showed, pinned under the status bar. The box came back only once
the person typed a letter blind.

**Cause.** The app follows the rectangle iOS shows while a field has the keyboard (`--app-top`). The sheet layer stayed
at the layout viewport's top, so when iOS panned the page for the focused field, the sheet went with the pan.

![Before: New's box off the top of the screen, only its chips showing](before/new-thread-keyboard-iphone.png)

Recording: [before/new-thread-keyboard-iphone.mp4](before/new-thread-keyboard-iphone.mp4).

**Built.** The sheet layer sits where the app does (`top: var(--app-top)`). The box sits on the keyboard with its
chips under it, on the iPhone 17 and on the SE.

![After: New's box on the keyboard, iPhone 17](after/new-thread-keyboard-iphone.png)
![After: the same on the SE](after/new-thread-keyboard-se.png)

Recordings:

- [after/new-thread-keyboard-iphone.mp4](after/new-thread-keyboard-iphone.mp4)
- [after/new-thread-keyboard-se.mp4](after/new-thread-keyboard-se.mp4)

Each is a tap on New, then typing "Add a dark mode toggle".

### 2. Search is the desk's palette on a phone (built in part)

**Before.** Search opened the desk's command palette as a popover:

- **No keyboard.** The keyboard stayed down, and the person reached to the top of the screen to tap the field.
  ChatGPT, Claude and Mail all raise it on the tap.
- **A zoomed page.** The field was 14px, because the palette is portaled out of the phone app's 16px type scale.
  Tapping it made iOS zoom the whole page, cut it off at the left edge, and leave it zoomed after the keyboard went.
- **Wrapped tabs.** "Pull requests" broke onto two lines, and the tabs were 24 points tall.

![Before: the palette as a popover, its tabs wrapping, no keyboard](before/search-iphone.png)
![Before: the field tapped, the page zoomed and cut off at the left](before/search-zoomed-iphone.png)

**Built.**

- **The keyboard comes up with the tap.** iOS raises the keyboard only for a focus made during a tap, and the
  palette's field mounts after its code loads. So `holdKeyboard` focuses a stand-in field inside the tap, and iOS
  hands the keyboard to the real field when it takes focus.
- **A 16px field.** Under a finger it's drawn at 16px, so iOS doesn't zoom.
- **Fits the screen.** On a phone the panel sits under the status bar, and its list ends above the keyboard.
- **One-line tabs.** Each tab keeps one line and is 36 points tall. Results are 44.

![After: one tap, the keyboard up, "retry" typed straight in](after/search-keyboard-iphone.png)

Recording: [after/search-keyboard-iphone.mp4](after/search-keyboard-iphone.mp4). It taps Search, types "retry" and
opens a result.

**Not built.**

- The field is still at the top. iOS 26 Safari and Mail put search at the bottom, under the thumb.
- Results still cut their place to "api · Codex · MacBoo…".
- A waiting Thread's result shows its raw command, "/bin/zsh -lc 'node …".

### 3. List rows cut the title and the ask to a dozen letters each (built)

**Before.** A waiting Thread's row put its ask beside its title, and on a 402-point screen both were cut short:
"Find the flaky p…" next to "Approve: node test/paymen…". Mail and Messages put the preview under the sender.

![Before: title and ask side by side, both cut](before/rows-iphone.png)
![Before: the same on the SE](before/rows-se.png)

**Built.** On the phone's screen the ask goes under the title, and the row keeps its 52 points. An iPad's rail keeps
both on one line, as the desk does.

![After: the title whole, the ask under it](after/rows-iphone.png)
![After: the same on the SE](after/rows-se.png)

**Not built.** A settled Thread's row has nothing under its title. Messages and Mail show the last message there, and
"The retry fix holds: 412 tests pass…" would say more than "1m". That needs the last reply's first line in the
listing.

### 4. A diff runs off the right edge (built)

**Before.** Review drew both line numbers and then about forty characters of code. Every changed line past that ran
off the screen and had to be slid sideways, one file at a time.

![Before: the backoff file's lines cut at the right edge](before/diff-iphone.png)

**Built.** Under 640 points the lines wrap under themselves, as GitHub's phone app shows them. The numbers stay on
each line's first row.

![After: whole lines, wrapped](after/diff-iphone.png)

### 5. The smallest targets under an answer (built in part)

**Before.** Copy answer and Fork were 36 points tall. The changes line's Review and Undo were words 20 points tall, a
few points apart ([before](before/answer-footer-iphone.png)).

**Built.** Under a finger each takes a 44-point target that reaches into the space around it, so the footer stays the
height it looks.

| Target | Measured before | Measured after |
| --- | --- | --- |
| Copy answer | 36 | 44 |
| Fork | 36 | 44 |
| Review | 20 | 44 |
| Undo | 20 | 44 |

Each height is the band, through the target's middle, where `elementFromPoint` lands on it. Both columns were
measured that way in WebKit with touch emulation against the stack, the base build and this branch's build in turn.
The new check measures the after column again.

**Not built.** The floating capsule ("App running · Open", 34 points) and the jump-to-newest arrow (34 points) stay
small. Reaching their targets past their glass took the bottom of Fork's target, since the capsule floats a few
points under the last answer. That waits on finding 8.

### 6. A sleeping Mac looks busy for a minute and a half (not built)

With the scratch Mac stopped (`SIGSTOP`, as a lid closing does) and a Thread open on it, the phone said "Syncing…" in
the bar and "Working 5m 58s" with a ticking clock for about 90 seconds. The open question had no answers to tap, and
"App running · Open" was still offered. Only then did it say "MacBook Pro is asleep or offline". A native client says
"Waiting for network" at once.

The gateway knows the link went quiet. It could tell an open Thread as soon as the device's link stops answering,
rather than when its quiet timer runs out. When it does, the Working clock should stop, and the capsule should drop
the app. 20 seconds after the Mac woke, the Thread still said asleep; how long it took to come back wasn't measured.

![Before: in the first minute, a ticking Working and Syncing…](before/mac-asleep-first-minute-iphone.png)

### 7. Images in an answer don't show (not built)

An answer that showed a picture (`![The desktop icon](…/shots/icon.png)`, a file in the project) came out as a file
link cut to "The d…", saying "This Thread has no saved copy of this file." Claude and ChatGPT show the image inline,
and a tap opens it full screen. The picture isn't included here: its step line showed the scratch Mac's home folder.

### 8. "App running · Open" floats over the transcript (not built; first scan's 9)

The capsule floats a few points above the composer. When an app runs it covers the last lines while the transcript
scrolls, and the jump-to-newest arrow sits beside it at 34 points
([before](before/capsule-over-text-iphone.png)). It would fit in the Thread's bar, beside ⋯, as a Live Activity sits
in the Dynamic Island. Or it could join the composer's status row, which already folds away with the keyboard.

### 9. New covers the ends of rows and the view switch (not built; first scan's 11)

The floating New button sits on the right end of whatever row is behind it: a row's age, "Failed", and on the SE the
view switch's "Recent". Mail puts compose in its bottom bar, and Messages puts it in the top bar.

### 10. Words that read as the desk's (not built)

- **Changes line.** Under an answer: "3 lines not sure whose" and "No changes for sure · 1 file not sure whose".
- **Settings.** For a fake Mac gone quiet: "The connection to Mako's shared host was interrupted. This window
  reconnects on its own." A phone has no window, and the person has no shared host.
- **Access sheet.** New's Access sheet said "To change it here, turn on one of your Macs with Mako" while the scratch
  Mac was on.

These strings are shared with the desk, so changing them is a wording pass of its own.

### 11. Failed Threads don't reach Finished (fixed by the list's owner)

"Fail this turn", a turn the scripted model refused, showed "Failed" in its row but never stood under Finished. Nor did
Studio's failed Thread. The first scan says Finished lists finished and failed turns not yet read. `needs-you.ts` and
`needs-you-section.tsx` belong to other work, so this is listed and not changed.

The mock phone scene also logs `TypeError: conversations.peek is not a function` from `needs-you-section.tsx:436`,
since the mock client has no `peek`.

Both are fixed on the same branch: a failed turn not yet read now counts as ended unread (`endedUnread` in
`rows.ts`), and the phone Apex and web desk stand-in clients have a `peek`.

### 12. Sign-in sits at the top of the screen (not built)

The sign-in card's GitHub and Google buttons sit in the top third, out of a thumb's reach, over the art
([SE](before/sign-in-se.png)). That page is the gateway's, not this repository's.

### 13. Smaller things

- **The bar's title.** "Threads" is 17 points. Mail and Things use a 34-point large title that shrinks into the bar as
  the list scrolls, which tells the person where they are at a glance.
- **Haptics.** There are none. iOS Safari has no `navigator.vibrate`. Since iOS 18 a `<input type="checkbox" switch>`
  toggled from its label gives the system tick, which could mark Allow once, a swipe passing its threshold, and a
  send. The Simulator can't feel it, so it would need a real iPhone to judge.
- **The approval on the SE.** As in the first scan's 8, the approval card and the composer take most of the SE's
  screen ([SE](before/approval-se.png)).

## Not verified

- **A real iPhone.** Everything here ran in the Simulator. Touches were real XCUITest events, but no finger, haptic
  or real network was involved.
- **The Home Screen app.** Items 1 to 5 were checked in a Safari tab. The sheet and Search use the same `--app-top`
  and keyboard rules in a Home Screen app, but that wasn't run.
- **Notifications.** Web push needs a Home Screen app and a push service, as in the first scan.
- **Landscape, light appearance and iPad.** Not looked at in this scan.

## Tests

`scripts/test-phone-reach-ui.mjs` runs on the mock Apex scene at an SE's size, under a finger. It checks:

- a waiting Thread's ask under its title
- a sheet layer following `--app-top`
- Search taking focus inside the tap, then handing it to its 16px field, with one-line 36-point tabs and 44-point
  results
- a long diff line wrapping with no sideways scroll
- Copy answer, Fork, Review and Undo each a 44-point target

On the code before these changes it fails at its first check.
