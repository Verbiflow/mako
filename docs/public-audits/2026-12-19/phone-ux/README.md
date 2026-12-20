# The phone web app in a 30-second visit

Someone takes out their phone because a notification said a Thread needs them, or just to check in. They have one
hand and about 30 seconds. This audit asks what Mako's web app costs them in that visit, measured in real iPhone
Safari in the iOS 27.2 Simulator at three sizes:

| Device | Safari viewport (CSS px) |
| --- | --- |
| iPhone SE (3rd generation) | 375 × 549 |
| iPhone 17 | 402 × 714 |
| iPhone 17 Pro Max | 440 × 796 |

The account in every picture is a local test stack. A scratch Mac runs real Codex turns against a scripted model,
with Threads asking to run a command, asking a question, finishing, and failing. Clicks were sent through Safari's Web
Inspector, so they are synthetic. Measurements are `getBoundingClientRect` heights, counted as points.

The findings are ranked by what each one costs the person in that visit. Items 1–5 and part of 8 are built on the
`phone-ux` branch. Before and after pictures are in `before/` and `after/`.

## What already holds up

- **No horizontal scroll.** No screen measured scrolled sideways, at any size.
- **Readable type.** Body text is 16px; labels are 12–14px. Nothing needs a pinch to read.
- **Native-style navigation.** Screens push with an edge swipe back, and menus open as bottom sheets.
- **A composer pinned to the bottom.** It has dictation and a suggested reply ("Use"). Its 36pt controls carry 44pt
  hit areas.
- **Compact transcripts.** A finished turn shows its final answer with the steps folded into one line, "3 steps ·
  ran node test/payments.mjs" ([before/thread-finished-iphone.png](before/thread-finished-iphone.png)).
- **An approval card in the Thread.** It sits above the composer with 44pt rows.

## Findings, ranked

### 1. What needs you is below the fold (built)

The list opened on a four-step setup card, Search and Inbox rows, a view switch and an empty Apexes section. The
Threads that were waiting came after all of that:

- On the SE, not one Thread row was on the first screen.
- On the iPhone 17, the first waiting row sat about 73% of the way down.
- On the Pro Max, it sat about 65% down.

Someone opening the app from a notification couldn't see what wanted them without scrolling.

![Before: the list on SE, iPhone 17 and Pro Max](before/list-se.png)
![](before/list-iphone.png)
![](before/list-promax.png)

**Built.** The phone's first screen is now "Needs you". Each waiting Thread is a card at the top of the list, with
approvals first, then questions, then anything else waiting. Within each group the newest comes first, which is the
one whose notification brought the person here. Five cards show; a row links to the rest in the Inbox. The list
follows below.

![After: Needs you first on SE, iPhone 17 and Pro Max](after/list-se.png)
![](after/list-iphone.png)
![](after/list-promax.png)

### 2. Answering takes four screens, and the ask is cut off (built)

To allow a command, the person went list → Inbox → Thread → Allow. The Inbox row read "Approve: node test/paymen…",
so they couldn't judge the command until they had opened the Thread.

![Before: the Inbox truncates the ask](before/inbox-iphone.png)
![Before: the approval inside the Thread on SE](before/thread-approval-se.png)

**Built.** A card answers in one tap where one tap is enough:

- **An approval** shows the whole command in mono, with **Allow once** and **Deny**. It never offers "Allow matching
  commands" in one tap.
- **A single question with up to four answers** shows each answer as a button.

Anything else gets one button that opens the Thread:

- several questions
- typed words
- a secret
- a sign-in or a link
- more than four choices
- a conversation the page hasn't read yet

The card dims while its answer is sent and sinks away once the agent takes it. The same cards replace the Inbox's
rows.

![After: one tap answers the question; the Thread moves to Finished](after/question-asked-se.png)
![](after/question-answered-se.png)
![After: allowed from the list](after/approval-allowed-iphone.png)
![After: the Inbox's cards](after/inbox-iphone.png)

Recordings:

- [after/allow-from-list-iphone.mp4](after/allow-from-list-iphone.mp4): Allow once from the list. The card leaves, the
  count drops from 2 to 1, and the Thread goes on working on the Mac.
- [after/answer-from-list-se.mp4](after/answer-from-list-se.mp4): Blue answers the question from the list, and the
  Thread finishes into the Finished rows.

### 3. The setup card takes most of a small screen (built)

At "2 of 4" the setup card still listed every step, two of them struck through. It took 444 of the SE's 549pt.
Its Put away button was 40pt.

**Built.** On the phone the card is one 44pt row, "Finish setting up · Add Mako to your Home Screen · 2 of 4". It
sits below Needs you and unfolds to its steps on a tap. Put away is now 44pt.

![After: the setup card unfolded on the SE](after/setup-unfolded-se.png)

### 4. Search and Inbox rows push the Threads down (built in part)

Search and Inbox were full-width rows at the top of the list, above a view switch (Apexes, Projects, Recent).

**Built.** Search and the Inbox are now icons in the bar. The Inbox icon carries the count of what needs you. The
view switch is 44pt tall on touch.

**Not built.** The empty "Apexes · New Apex" section still takes a row and a heading when there are no Apexes.

### 5. Finished turns aren't on the first screen (built)

A turn that finished while the person was away was a row somewhere in the list. Its unread dot was the only sign.

**Built.** A "Finished" section under Needs you lists the three most recent unread finished or failed Threads, with
their age or "Failed". A row links to the rest in the Inbox.

### 6. On the SE, an approval in the Thread hides the agent's message (not built)

The approval card and the composer take about 75% of the SE's viewport. The agent's message about what it's doing
scrolls out of sight. The Needs you card now handles most approvals without opening the Thread.

![Before: approval and composer on the SE](before/thread-approval-se.png)

### 7. "App running · Open" floats mid-screen at 34pt (not built)

The app capsule sits over the transcript, between the message and the approval or composer. It's under 44pt, and it
covers text as the transcript scrolls.

![Before: the capsule over a question](before/thread-question-iphone.png)

### 8. Touch targets under 44pt (built in part)

The red boxes mark what measured under 44pt.

| Target | Height | Status |
| --- | --- | --- |
| View switch | 32 | Built: now 44 on touch |
| Setup card's Put away | 40 | Built: now 44 |
| Copy answer and Fork | 36 | Not built |
| A finished turn's steps line | 36 | Not built |
| App capsule | 34 | Not built |

The composer's 36pt buttons look small but have 44pt hit areas, so they're fine.

![Before: small targets in a Thread](before/targets-thread-iphone.png)
![Before: small targets on the list](before/targets-list-se.png)

### 9. The new-Thread button covers row ends while scrolling (not built)

The floating compose button sits over the right edge of the list, where each row shows its age and state
([before/list-iphone.png](before/list-iphone.png)).

## Not verified

- **Notifications opening the exact Thread.** The code path exists, but web push needs Mako added to the Home Screen.
  That couldn't be done in the Simulator here.
- **State kept when backgrounded.** Resume belongs to separate work on speed and resume.
- **Real touch.** Taps were synthetic clicks through Web Inspector. The recordings come from
  `simctl io recordVideo`, so no finger is drawn.
- **The Safari toolbar band at the bottom of the SE.** It's visible in the after pictures and is out of this work's
  scope.

## Tests

- `scripts/test-web-client.ts`: which asks a card answers in one tap and which open their Thread; Needs you's order.
- `scripts/test-inbox-ui.mjs`: on the mock phone, the bar's Search and Inbox, Needs you at the head of the list, and
  answering in place in the Inbox.
