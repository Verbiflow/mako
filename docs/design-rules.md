# Design rules

This page holds tokens, chrome, motion and component rules (docs/design.md is the reference page). It was a section of AGENTS.md until 2026-12-09; AGENTS.md now holds only the rules that apply everywhere. Add to this page, not to AGENTS.md, when you change what it describes.

## Design rules

`docs/design.md` is the one reference: tokens, shape, the fin, the components to use and the motion rules, in a page.
`npm run lint` refuses radius classes, literal colours in classes and stylesheets, and the old accent
(`scripts/check-design-tokens.mjs`); the rest is review.

- Tokens live in `src/index.css` and nowhere else. No literal colors in
  components. Chrome (`--shell`) carries no shadow, ever. **No lines in the
  chrome.** The title strip, the rail and each pane's tab strip sit on the
  shell; a pane's body is the surface; panes side by side are parted by a 6px
  gutter of the shell (`Divider`, whose bar shows only under the pointer), and
  a pane's sections by tone and spacing, never a hairline. The composer is
  one box in the transcript's column, a tone up from the pane and floated by a
  soft shadow, never outlined (Console's chat style frames its draft in a hairline, as a terminal's prompt line:
  `docs/transcript.md`, "Chat style"), the same in a new Thread, an existing one, a resting pane and the
  web app's on every form (`composer-frame.tsx`, which `web-client/composer.tsx`
  draws too: a phone's and an iPad's take a finger's sizes, a 36 px send and a
  44 px control row and status line, and keep their mic; a Thread's status
  line folds away while the on-screen keyboard is up and comes back as the
  field lets go, New's never). Hairlines stay
  for content (a diff's file headers, a table, an image's edge) and an input's
  focus; a button is a tint (`Action tone="tonal"`) or bare, never outlined, and
  `npm run lint` refuses a full `border` class outside the content edges
  `eslint.config.js` lists. **Every corner is square**, as the fin is: the radius tokens
  (`--radius-*`) are all 0, so panes, rows, tabs, cards, fields, buttons,
  menus, dialogs, toasts, the composer, the prompt bubble and avatars meet
  at square corners. Only what means a dot (status dots, the unread sphere,
  a switch's knob, a sheet's grab handle) is round, through `rounded-full`;
  a device frame drawn to its hardware keeps the hardware's corners.
- **Two rails and the conversation between them; a tab is opened on purpose.**
  The right rail is on the shell like the left: `SideRail` draws one bar of
  tabs (`SideTab`: the surface's `icon` at 16px, and only the open tab its
  name after it, at any width, going first as the bar narrows; every tab's name
  and key in a tooltip), Overview first for an Apex or Thread with Fins, each with its
  `reading` as a small count or dot after the icon (files changed, pull requests
  open, who needs the person in the attention hue, a live control), the open
  surface's `actions` at the bar's end, and `useOffered` keeps a tab
  away while nothing stands behind it. More panels keeps Setup and desktop Control reachable. Opening a tab takes the name with it and
  the tabs glide to their new places by `transform` (`useTabBarFit`), so a
  closed tab keeps its width and the bar never jumps. A touch sheet draws the same tabs as words. A reading
  selects its own fact, so a token repaints no row. Changes is a list and a
  diff opens as a tab (`changesView` keeps Review, every diff in one scroll,
  in Settings). No Fin has a tab for starting: the Shiver card and the rail hold
  them, and `OpenFinTab` is the one tab of the Fin opened in place, whose close
  is the Apex again. The phone has a count in the bar (`PhoneFinCount`) and the
  Shiver card, whose rows open a Fin through `RoutedOpenContext` on the web, as
  `openFinInApex` does on the desk; a laptop's browser draws the same rail
  (`WebSideRail`: Changes, Files and Agents, at the desktop's width) and one Fin tab. Open Fins hold no state that can
  outlive them: `openFinInApex` is the one way in, routed by `windowRoutes.fin` where a Thread's page holds the Fin; the
  browser's `DeskFin` keeps its Apex inside the Fin, Agents keeps only that it's open and reads whose roster from what's
  on screen, and `watchApexView` ends the desk's view once anything else shows. `test-side-rail.tsx` holds the rail's
  tabs (their order, which are offered, the readings' words, the arrows), `test-apex-overview.ts` its Agents row and a
  Fin opened in place, and `scripts/test-fin-roster-view.ts` the Fin's view through closing and another Thread, and
  what Agents and the rail read on each.
- On Glass the title bar, rails, resize handles and rail footer share one continuous background.
  The active Thread and the open tabs share one accent fill. The two rails divide groups by space and
  tone. The Thread list and the Overview fade their rows out only at an edge with more rows beyond it. Each row
  there takes a gradient of its own, the edge's ramp over that row alone (`use-scroll-edges.ts`), not a painted
  shadow, so the edge needs no colour to match the look or the artwork under it. Not one mask on the list: a masked
  list re-renders through a pass of its own each frame a mark in it moves, which held 186 MB in the GPU process for a
  working Apex; the one to three rows at its edges are small.
- A list that holds working marks has no CSS mask, and neither do the marks' moving parts: a masked box with
  something moving in it is rendered again through a pass of its own every step. The glint on a working fin is a
  strip of its steps, each clipped in the SVG, sliding behind a rectangular clip (`live-mark.tsx`).
- **One count and one vocabulary for an Apex's Fins.** Every surface (the
  composer's chip, the Shiver card, the rail Apex's tip, the Overview, the stop
  card, the phone's row) counts from the Thread's one roster
  (`threadChildren` / `threadRollup` in `src/state/apex-fins.ts`) through
  `rollup`, and words it with `rollupLine`, `rollupChip` or `rollupLabel`
  (`packages/host/src/contracts/children.ts`). They are Fins, never agents,
  and they stand as needs you, working, queued, idle, failed or done; an idle
  Fin is open for its next message, so it is neither working nor done and is
  never background work. A Fin's step reads as a phrase (`readableStep`:
  "Running gh pr checks 340", "Reading desk.tsx"), never the raw command or a
  home path. "Waiting on 4 agents" beside "3 Fins working" is what happens
  without this; `scripts/test-apex-row-fins.ts` and `scripts/test-fin-roster-view.ts`
  read the rail row, the phone's row, Agents and a Session's chip from one roster
  and require the same numbers, and `test:fin-words` holds the words.
- **A Fin can stop before its work ships.** The Shiver card puts the person's decisions first, then every
  active or queued Fin, including ones without a pull request. Open work keeps outstanding handoffs, failed
  work and waits visible. Only the remaining inactive Fins fold under Finished. A single row per Fin keeps
  every choice and the existing landing Cancel control. The header leaves the detailed rollup to screen readers.
  Pull links show the last stage the host observed. Only a confirmed queue receipt or queue reading says
  when it was queued. The timestamp stays fixed until another confirmation. A changed head never inherits that receipt. Closing or merging a pull request
  removes its linked work without settling any report. A newer observation can show a reopened pull request.
  Reviewing a report leaves the Fin's own open pull request visible. Dismissal and supersession apply only to
  the named revision. Separate requests share one link. The view starts no GitHub reads.
  Older delivery records remain visible until settled. A missing reply says “Verify delivery” and never offers a retry.
  On overflow the header jumps to Open work and back to the top. `&fins=delivery` on the mock Apex scene
  shows a mixed roster. Add `&fincount=380` for one open handoff after 379 working Fins.
- **A Fin's row says how long it has stood as it does, never how old it is.** `childSince` is the one rule, carried
  as the entry's `since`: a working Fin's current turn, from when its request was dispatched (`dispatchedAt`), since a
  message can wait long after it's admitted; one waiting on its own Fins from when its turn ended; each other state
  from when it got there. A working Fin with no known turn says no time. Its line always says something (`At work`
  with nothing else known), and "answered" only for an answer to this turn, in plain words: a plain message from its
  Apex may close a question (rule 13), and it's still the next job and not an answer. `npm run test:fin-row-time` holds the rule, and
  `test:orch-deliver` the real turn and `scripts/test-shiver-card.tsx` every row's form.
- **The notice above the composer speaks for what the person did.** A steer Mako sent by itself (a Fin's digest, an
  Apex's message) raises nothing, whatever became of it, and hides nothing of theirs: what the harness didn't take goes
  as the next turn, which is Mako's to handle. `actionNotice` picks the person's newest, and `sentByMako` tells them
  apart by Mako's header, so a row already kept stops raising it. What stands over the composer keeps to its edges, on
  every form: `npm run test:steer-notices` holds both.
- **Every message wears who wrote it, as a square** (`message-avatar.tsx`):
  the person's own face beside their prompt, at its last line; an agent's
  fin, still, with its harness as the badge, on its reply's byline; and a
  Fin's own fin beside each report it sent its Apex (`FinReport`), where the
  person's face stands, or at the block's start for one that needs someone
  (`ReportBlock`). Every avatar is square, the rail footer's too. Real shadows exist only on
  what stands above the page, in three levels (`docs/design.md`, Tone): `--elevation-surface` for the pane,
  `--elevation-raised` (`.raised-panel`) for what stands over the conversation and belongs to it (every ask and notice
  over the composer), and `--elevation-floating` (`.overlay-panel`) for menus, popovers, the palette and toasts.
- **The ramp is warm neutrals — red-shifted near-blacks, warm off-white
  text — and stays that quiet.** The one accent is the brand's sea
  (`--sea`): the steel blue of the fin's lit face in the icon kit
  (`mako-icons/_masters`, #415f81 to #6386a6) and the marketing site's own
  `--sea` (the hosted site's), hue 245. Until November 2026 the accent
  was an orange "ember" that appeared nowhere in the brand. It is
  punctuation: the open Thread's lit fin, the glint crossing a working fin,
  the composer caret and its send once there is something to send, at most
  one badge. Never on links, borders, focus, selection, hover
  fills, icons at rest, or any fill larger than a badge; if two sea moments
  are visible in one pane, one is wrong. Selection and hover are tints of the
  text colour (`--fill-hover` / `--fill-selected`), never the accent. Beyond
  sea, hue appears only where it carries meaning: diff add/remove, error,
  warning.
- **Every Thread and Fin wears Mako's fin, doing what it does** (`LiveMark`,
  `src/components/ui/live-mark.tsx`; states, kinds and motions in
  `src/lib/live-mark-state.ts`). A Thread is the two-tone fin of the app icon,
  a Fin the plain fin, and the harness a small square badge in the corner:
  the harness is secondary, the brand's fin is who. The fin itself moves, one
  calm gesture a state, as Grok Bot's character does rather than a spinner
  beside an icon: a working fin catches the light (a band of the sea crosses
  it, clipped to its outline), and thinking it bobs, writing it glides,
  running a tool it braces in two steps (`motionOf` reads which from the
  status line or step), its turn done with work still running it bobs at
  half speed, needing you it turns the attention violet over a breathing
  waterline,
  asking its Apex it drifts, failed it lists over in negative; queued, idle
  and open elsewhere are still and dimmed, and an answer to read wears the
  unread sphere. The open Thread's face takes the sea, the pane's one accent.
  The rail, the tabs, the Agents panel, the Shiver card, the Inbox, the folder
  chip, the asks and the phone draw this one mark, and avatars draw it still.
  On the Shiver card the mark shows that a Fin is starting or working.
  Its step changes as soon as it arrives and the words stay still.
  The mark’s motion is `transform` and `opacity` on HTML boxes only (an SVG
  element's own transform runs on the main thread), every moving layer runs
  on the shared clock and rests off screen (`observePhaseLockedAnimation`,
  whose play-state rule must stay as specific as the state rules' shorthand
  or they reset it), and no React state moves it. Every gated animation (the
  marks, spinners, the Shiver bar) moves in steps, 30 a second, on one grid
  (`motion-steps.ts`, loaded with the first to move): the compositor draws
  nothing for a frame where nothing changed, so a working Apex on
  screen costs the GPU process 6–7% of a core where it cost 15% at the
  display's 120 Hz (`npm run audit:desk -- --phases motion`). A `Shimmer`
  label's bright crest is a copy of its words under a mask, both sliding on
  the compositor (`.shimmer-crest`): the words never repaint, where a sweep
  set from script repainted each label's row 15 times a second (the working
  Apex painted 51 times a second, now 7). A moving mark holds a layer of its
  own (`will-change: transform`), so what paints after it isn't promoted for
  overlapping its animation: renderer tiles 153 → 115 MB on the working Apex
  (`npm run audit:desk -- --phases layers`). Keep each loop
  a whole number of thirtieths of a second long. `npm run bench:live-marks`
  holds 500 moving marks, and the desk at 500 more Apexes watched in one load
  with its marks stopped and then moving, to no React commit, no layout and
  no style pass per frame; `scripts/live-marks.html` draws every state.
- **A popover at its control, not a dialog in the middle.** A short choice, a small form or a confirmation opens where
  it was asked for, as a menu does: at the button or the menu's row that was pressed, with nothing dimmed and the desk
  still there, closed by Escape or a press outside (`AnchoredPopover`, `src/components/ui/anchored.tsx`). "Stop
  sharing? [Stop] [Cancel]" sits at Stop sharing. The person, on 2026-12-09, of a centered "Share this Thread" dialog:
  "Instead of occupying the whole center of the screen and dimming everything in the back." What it does:
  - It opens at its anchor: a ref's element, or `pressedAnchor()` (`src/lib/pressed-anchor.ts`), the control last
    pressed by pointer, Return or Space, or by a key of its own on a focused row (T on an automation), for one asked
    for from state (`confirmAction`, Wait › At a time…). A menu's row gone with its menu leaves the place it was
    pressed at; with nothing pressed (a chord on the window) it opens near the top, centered, as the palette.
  - Once drawn it never moves: the side that fit and its offset along it are kept, so a list that loads or a line that
    answers grows it in place, and a press aimed at a row lands on that row (#2097). A list that arrives later keeps
    its room while it reads (Restore a version keeps three rows).
  - Focus goes in, and back to the anchor when it closes; arrows step between its buttons and Return presses one. A
    menu that closes as it opens hands focus to its own button a moment later; the popover takes it back.
  - At a phone's width it is a sheet along the bottom, its full width, with nothing dimmed over the app.

  The web app's `Sheet` (`src/web-client/sheet.tsx`) follows the same rule: on a phone a sheet from the bottom, wide a
  popover at its chip (`anchor`) or at the control pressed to open it, and nothing behind it dims in either form; its
  backdrop only catches a tap outside. Its layer sits on the rectangle iOS shows (`top: var(--app-top)`, as the app
  does): iOS pans the page when a field takes the keyboard, and a layer at the layout viewport's top carried New's
  field off the top of the screen.

  What takes the whole window is few, and listed with why in `scripts/check-centered-modals.mjs`, which `npm run lint`
  runs: a lightbox, drawing on an image, Expand table, a record's raw entries, the palettes, Settings' page, quitting
  Mako, What is where, and the web app's running-app viewer (`<Sheet viewer>`). Every other surface of the inventory of
  2026-12-09 opens at its control now (#2143, #2144, #2147 and the web app's sheets after them). The check refuses a
  new `ui/dialog`, Radix dialog, hand-drawn scrim, `<Sheet viewer>` or tinted sheet backdrop outside that list, and an
  entry that no longer opens one, so the list only shrinks. `npm run test:anchored-popover-ui` holds the
  primitive: at its control, nothing dimmed, the keys, held while its list arrives, a sheet on a phone.
- **Three UI type sizes only** — `text-label` (12), `text-ui` (14),
  `text-title` (16) — plus prose (16) and code (12). Weights come off
  Geist's variable axis as 440/530/640 through the standard `font-normal`/
  `font-medium`/`font-semibold` classes. No literal `text-[Npx]` in
  components; eslint enforces both this and the raw-hue ban. Keep semantic size
  names registered as font sizes in `cn`'s Tailwind merge configuration; otherwise
  a text-color utility can silently erase the size and fall back to body text.
- **No uppercase micro-labels.** Section labels are sentence case with no
  letterspacing. Uppercase + tracking at 10px is the most recognisable tell of
  a generated interface and it costs legibility for nothing.
- **Every number carries its noun.** A bare `33%` next to a bare `$6.62` is
  decoration that looks like information. Write `context 141K/400K` and
  `$6.62 spent`.
- Geist for UI, the platform monospace for code. Do not ship a code webfont.
- **An app's output draws like a terminal app** (`src/lib/terminal-renderer.ts`, the Output dock). It draws with
  WebGL while it's on screen (`drawWithWebgl`; a hidden one gives its context back, a lost context leaves it in
  xterm's DOM renderer until it shows again): a screen of per-cell colour cost the DOM renderer 17 ms a frame and
  WebGL 1 ms, and WebGL draws box drawing and block glyphs to the cell's edges. Widths are Unicode
  11's, so an emoji takes two cells; rows are 1.15 of the font's line (16 px at 12 px); text a program colours too
  close to its background is moved to 3:1 against it. The ANSI colours are tokens (`--terminal-red` … in
  `src/index.css`): each bright one a step lighter than its normal one, white the text's own in the dark theme and
  black the page's ink in the light one. The Output dock's code loads when it first opens, never in the desk's start
  (`output-lazy.tsx`).
- Two curves: `--ease-out` for everything that arrives, `--ease-swift` for
  everything that leaves — exits faster than entrances. Entrances stay under
  250ms and nothing animates from `scale(0)`. Anything triggered by keyboard
  many times a day (the palette) moves only enough to be seen arriving
  (opacity and a 0.98 scale on `--duration-menu`, out on
  `--duration-menu-out`) and never delays the caret: it is in the field on
  the chord's frame.
- Pressable surfaces carry the `pressable` class.
- The browser icons in `public/icons` and the Mako Browser extension's in
  `browser-extension/icons` are generated by `npm run icons:browser`, never
  exported from the icon kit. A dock tile can
  carry the fin at 46% of its canvas; a 16px favicon downscaled from that
  artwork is a dark square with a smudge in it, which is what shipped until
  the set was redrawn. `scripts/build-favicons.mjs` holds the fin as two
  cubics traced from the desktop master and fills the tile with it. The
  development set, which a Vite plugin serves on `serve`, is the kit's light
  treatment — aluminium ground, graphite fin — so `npm run web` and the
  installed app are never the same six pixels in a tab strip. No hue enters
  the mark: the kit has a light and a dark treatment and that is the
  difference.
