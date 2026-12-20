# Chat style: Console

Settings › Appearance › Chat style › Console draws a Thread as a dense terminal log. It is a scoped stylesheet over
the same transcript DOM (`src/components/transcript/console.css`), not a second renderer, so virtualization, measured
rows, the prose and highlight workers and "never lose a paragraph" are the same code in both looks. Reader stays the
default; touch, phone and compact presentation always draw Reader.

Every shot is the fixture page `scripts/console-browser.html` (`src/dev/console-check.tsx`) at 1280×800, scale 2, in
headless Chrome, on `?scene=look`: the ten-turn conversation a side-by-side comparison with Tern's Console used (a
prompt, a thought, Read/Grep/Glob, to-dos, an Edit, a failing `npm test`, the fix, a passing run, a plan on the tenth
turn, and a Markdown answer). The fixture is made-up data: no real home folder, project or account.

## The shots

| File | What it shows |
| --- | --- |
| `dark-work.webp`, `light-work.webp` | The last turn opened: the fold's one summary, grey dots, file-name-first labels with times on a dotted leader, an Edit's diff with syntax colours, one line-number column and thin bars |
| `dark-fail.webp`, `light-fail.webp` | The failed `npm test`: its output in the text's colour inside a red frame, "✗ Failed · 7s" at its foot, a red ▾ in the gutter |
| `dark-answer.webp`, `light-answer.webp` | The answer at the pane's whole width: `##` heading, `-` list, a table as ruled columns, a `ts` fence, the plan as `[x]`/`[~]` rows; the composer one prompt line over one status bar |
| `dark-live.webp`, `light-live.webp` | A turn being written: "✻ Working for 17s" under the words |
| `dark-fold.webp`, `light-fold.webp` | A shut fold: "Worked for 3s", a glyph per kind of call (a grep and a glob share one) and "+3 −1" |
| `dark-composer.webp`, `light-composer.webp` | The resting composer: "❯ Ask Claude Code — / commands · @ files" over the model and where the work runs |
| `reader-dark-work.webp`, `reader-dark-fail.webp` | Reader at the same places, for comparison |

## Scrolling

The older fixture (`?repeat=8&settled`), 1440×900 at scale 1, one warm-up pass, then `Input.synthesizeScrollGesture`
at 2400 px/s from the end to the start and back, frames timed with `requestAnimationFrame` and the main thread with
`Performance.getMetrics`. Three runs each:

| | Reader | Console |
| --- | --- | --- |
| Mean frame | 16.68–16.70 ms | 16.67 ms |
| p95 frame | 16.70–16.80 ms | 16.70–16.80 ms |
| p99 frame | 16.80 ms | 16.80 ms |
| Frames over 25 ms | 2–4 | 0–1 |
| Style recalculation | 58–62 ms | 46–57 ms |
| Layout | 18–19 ms | 14–16 ms |
| Script | 949–1011 ms | 985–1069 ms |
| Task total | 1379–1475 ms | 1373–1516 ms |
| Scroll height | 14790 px | 7426 px |

Console scrolls as smoothly as Reader. The same Thread is half as tall in Console, at the pane's whole width with
17 px lines, so a scroll of the same speed crosses twice as much of it.

## Reader unchanged

Reader screenshots at the top, middle and end of the fixture, light and dark, taken from main and from this branch,
differ only in antialiasing, plus two intended changes in both looks: a thought line keeps the underscores inside a
name (`MAX_ATTEMPTS`) instead of dropping them as Markdown, and a plan a newer one replaced reads "Earlier plan ·
its heading" rather than "Plan · Earlier revision · Proposed plan". Everything else this round changes is Console's
alone: Reader's diff, failed output, fold, table and composer draw as before (`reader-dark-*.webp`).

## Switching

Measured on the first version of this branch: Console at `acp-user-23`/`acp-user-26` → Reader shows `acp-user-26` at
the top → back to Console at the identical scroll offset (1136 px, same rows at the same offsets). The pane's bookmark
lives above the timeline the style remounts, which these changes leave alone.
