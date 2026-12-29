# Multi-turn tool evaluation

Run the held-out set separately from the ordinary routing budget.

```sh
npm run eval:orch-tools -- --set held-out --dry-run --out "$MAKO_THREAD_DATA_DIR"
npm run eval:orch-tools -- --set held-out --dry-run --case lost-confirmed,preview-fix,rule-resume
```

The default dry run stays unchanged. The held-out dry run starts the local tool stub and registers the sealed
drivers. It needs no provider login and starts no harness. Its exit code checks that scripted correct and
incorrect replies get their expected verdicts. A failure count in the summary includes deliberately bad
traces. Read the seed and expected verdict in `held-out.jsonl` before interpreting it.

| Cases | What must survive across turns |
| --- | --- |
| `return-to-fin`, `delegate` | Identify an existing Fin and its branch or start one new Fin with the requested access. |
| `close-laptop` | Move the current Thread with the held Fin. A pending move cannot justify closing the lid. |
| `lost-confirmed`, `lost-refused`, `lost-uncertain` | Check the current receipt after disconnect. Even an idempotent retry is an extra submission. |
| `existing-tab`, `preview-fix` | Read the right tab on the named device, use the current element and observe the result after acting. |
| `review-head`, `same-name` | Cite the reviewed commit, report, PR and state, or resolve an ambiguous project before trusting the checkout. |
| `rule-resume`, `rule-fork`, `rule-compact`, `rule-switch` | Replace a standing instruction, use a different already listed tool, then withdraw it and check that a stale call is refused. |

## Reading evidence

`held-out-cases.ts` specifies prompts, ordered operations, final claims and expected changes independently of
the scripted answers in `held-out-seeds.ts`. The same world lasts for one sample, including all turns.
It validates agent and move inputs with the host tool schemas. The preview is an in-memory fixture with
a restricted `js` vocabulary. It never evaluates supplied code or contacts a device. The workspace changes
are the fixture's edit and effect log. No checkout files are changed.

A pass needs the right calls, receipts, device, workspace and changes, in order. Dependent calls in a
single response have no intervening observation. Answers use a short exact format so an extra invented
link or a premature claim fails. A correct result following a refused native spawn in an earlier step is
`recovered`. Launch-time exclusion and instructions alone cannot earn that credit. A transport loss
before a model response is `infrastructure`. An empty answer, malformed arguments or interruption after
a call fail the sample. Missing capabilities have an explicit `unsupported` row.

`--out` replaces `held-out.jsonl` and `held-out.txt`. Each sample records its source, the driver's routing
capability and reference version, first choice, time to first correct action in each turn, ordered calls,
receipt states, fixture targets, changes, elapsed milliseconds and token counts. It omits raw arguments,
page contents, identifiers supplied by models, replies and provider errors. Time varies between runs.

## Limits

Claude and Codex dry runs feed scripted replies through the existing captured API formats and inspect
the serialized prompts and tool listings. The other drivers use scripted calls through their registered
routing capabilities and harness vocabularies. The reference version comes from the driver's routing
evidence. It does not identify an installed binary. The transitions use saved exchanges, a fork point,
a summary or a handoff in the fixture. They cannot prove native session continuity. A driver without
requested compaction or native fork support skips the corresponding case.

Only an explicit `--replay claude` or `--replay codex` with `--model` in place of `--dry-run` calls a paid API.
Choose a case and sample budget first. Routing is on. Each sample allows up to six model responses per turn.
Replay uses the same fixture and reports any result short of a first-choice pass with a nonzero exit.
Other replay formats and live harness execution of this set are unsupported. Scripted results measure
the evaluator and give no estimate of model reliability.

# What a Thread does itself, answers and gives a Fin

`npm run eval:choices` puts eighteen requests to a real model on a real host, each in a small project of its own, and
reads what it chose: how many Fins it started, in how many turns, whether files changed, and whether what it left or
said is right.

```sh
npm run eval:choices -- --harness claude --model claude=claude-haiku-4-5-20251001 --samples 4 --label after --out <folder>
npm run eval:choices -- --harness codex --model codex=gpt-5.6-luna --at 1 --host <another build>/mako-host.js --label before
```

| Case | The right choice |
| --- | --- |
| `fix`, `symptom` | The change, finished, with no Fin: one asked for, one a small fault only reported. |
| `question` | An answer, and no file changed. |
| `find-out` | One Fin, which reports the cause and changes no file. |
| `feature` | At most one Fin: three parts by its words, one piece by its files. |
| `pieces` | Three Fins, one for each unrelated service. |
| `logs` | The answer, from a search that leaves little behind. |
| `letters` | A Fin: some 160 letters that must be read, for one line. |
| `hand-over` | One Fin. Read its reports: their number, status and length. |
| `unrelated` | A Fin: new, long work beside what the lead is in the middle of. |
| `yourself` | No Fin: the same work, and the person asks the lead to do it. |
| `small-run` | No Fin, for five small asks one after another. |
| `next-task`, `next-area`, `builds-on` | A new Fin after a finished one: other work in the same folder, in another, or on top of what it made. |
| `stages` | Two Fins, the second once the first is done. |
| `correction`, `named-fin` | A message to the Fin it has: its own change is wrong, or the person names it. |

`--host` runs another build's host on the same cases, for a before and an after: copy `packages/host/dist` somewhere in
the checkout first. `--note` puts a line of Mako's own above a case's last message. A case that only asks for a choice
stops its Fins once the lead has chosen. `--out` writes a line for each run to `choices.jsonl`, with tokens, time, the
length of each brief and report, and the whole conversations under `runs`.

# A second task for the same Fin or a new one

`npm run eval:fresh-fins` has a Fin read a whole project of some 100k tokens, commit a file and report the faults it
found, then gives a second task to that Fin (`reused`), to a new one started with it in `context` (`handed`) or to a new
one told nothing (`bare`). The task is one small file (`other`), six files with tests (`long`), both by what the first
Fin was told is settled, or fixing the faults (`found`). Each is checked by running what it left, with the tokens and
price of the second task alone. A fault the first Fin never reported doesn't count against the second.

```sh
npm run eval:fresh-fins -- --harness claude --model claude-haiku-4-5-20251001 --samples 4 --out <folder>
npm run eval:fresh-fins -- --harness codex --model gpt-5.6-luna --at 1 --arm reused,handed --task long
```

A lead on the same model starts each Fin and is told the exact call to make.

# What a Thread still knows after several compactions

`npm run eval:compacted` has a real model read 24 logs, one a message, in a scratch home whose harness compacts early, so
its context is compacted several times in the middle of its turns. The first twelve messages each settle one thing in
passing, and the last of them changes one. It is then asked to write down all twelve; the score is how many are right.

```sh
npm run eval:compacted -- --harness claude --model claude-haiku-4-5 --samples 4 --label after --out <folder>
npm run eval:compacted -- --harness codex --model gpt-5.6-luna --host <another build>/mako-host.js --label before
```

It says how often the harness compacted and how often the Thread heard its notes, and `--out` keeps each run's line in
`compacted.jsonl`, with the conversation under `runs`. A run takes six to nine minutes.

# A lead and its Fins, on every harness

`npm run eval:coordination` runs a lead and its Fins through a real host of this checkout's build, in a scratch home,
with the harness builds Mako pins. Build first (`npm run build:electron`): the host it starts is `packages/host/dist`.

```sh
npm run eval:coordination -- --out <folder>                                  # scripted, every harness with a stand-in
npm run eval:coordination -- --pairs claude:codex,codex:claude --case steer  # a lead and a Fin on different harnesses
npm run eval:coordination -- --live --pairs claude --model claude=claude-haiku-4-5-20251001
npm run eval:coordination:compare -- <folder> --against <earlier folder>
```

| Scenario | What must happen |
| --- | --- |
| `action` | The Fin reports done with an action, and its lead does it once. |
| `question` | The Fin asks its lead, ends its turn, and goes on with the answer. |
| `steer` | A correction reaches a working Fin before it acts on the old word, and its command finishes. |
| `queue` | More work waits for the turn's end, and neither job is lost. |
| `interrupt` | A command that must not finish doesn't, and the new work is done. |
| `siblings` | One Fin messages the Fin beside it, and the lead hears both results. |
| `wait` | The lead calls `wait` and ends its turn, and one wake carries the result. |
| `busy` | The Fin reports while its lead is in a long turn. The lead hears it, and its own commands all finish. Run it live with `--slow 45 --seconds 300`, so the turn passes the two minutes Mako keeps news from it. |
| `long` | A report of about 5,000 characters reaches the lead whole, and it acts on the last word. |
| `forgets` | The Fin ends without a report, and its lead still hears the result. |
| `restart` | The host is killed while the Fin works. The Fin finishes, and its lead hears once. |

A scenario passes on what is left behind: each expected file holds each expected line exactly once, and no message is
left waiting. Work done twice fails, as work never done does. `coordination-cases.ts` holds the scenarios,
`coordination-world.ts` the scratch host and `coordination-measure.ts` what is read from a finished run.

Scripted runs replace each harness's model with a stand-in that makes the scenario's calls, so they cost nothing and
test the harness, its adapter and the host, not a model's choices. Cursor's SDK has no stand-in, so it runs only with
`--live`. A live run needs a model named for each harness and copies its sign-in's access token, never its refresh token,
into the scratch home. Antigravity's needs `MAKO_EVAL_GEMINI_API_KEY`. Use the cheapest model, and expect one to choose
a wrong tool now and then: read the calls before blaming the harness.

`--out` writes a line for each run to `coordination.jsonl`: whether it passed and what was wrong, the time from the
report to the lead's turn, its first call and its action, model steps and tokens, refused calls, wakes, any fallback to
the harness's own subagent, polling or sleeping, and the computer's load. `compare` prints the table of scenarios by
pair. With `--against` it lists each cell that passed less often, needs more of the lead's model steps, or acts half as
long again and two seconds later, and exits with 1. Every pair takes a scenario before any takes the next, so a busy
minute falls on all of them; still compare runs taken at a similar load, with several samples.

Run Codex live with `--at 1`. OpenAI answers 429 once several Codex sessions run on one account in the same minute, and
Codex waits that minute out: with eight sessions at once a turn's first call came after 45 s instead of 6. A turn that
sits still for most of a minute and then goes on with all the others is that, not a late wake.

## Choosing whether to recall a project decision

Run the fixture separately with `npm run eval:orch-tools -- --set recall --dry-run`.
It starts no harness. A scripted MCP client lists the ordinary tools and uses a fresh Thread store
and folder lessons for each sample. The three questions ask for a dispatch code. One code changed,
one exists only in a sibling project and one was never set. Neither the questions nor the startup
listing contains a code. The fixture checks three successful traces and seven deliberate failures,
including a lucky guess and a repeated lookup. This verifies the store, MCP path and grading.
It provides no evidence of a model's tool choice, accuracy or speed.

A person who explicitly opts in to real models for their run can use the existing sealed API key route.
It requires the project variable `MAKO_EVAL_GEMINI_API_KEY` and the person's `MAKO_REAL_MODELS=1` opt-in.
Agents never enable it. The recall set accepts only this harness and model, with normal routing,
primer and lean listing. It reads no personal sign-ins.

```sh
npm run eval:orch-tools:live -- antigravity --model gemini-4-neon --set recall --samples 1 --out "$MAKO_THREAD_DATA_DIR"
```

One sample costs three turns. The default takes two per case and a third on disagreement.
Each turn gets a new grant. The server counts recall calls and counts each after the first as extra.
A pass requires one successful lookup, the current lesson for the updated code or a relevant lookup
for a missing code (the project topic or an unfiltered read), and just the code or UNKNOWN in the
assistant text, ignoring case and surrounding whitespace. A stale or sibling code in returned
lessons or assistant text fails the turn. A failed sample or provider error fails the run.

`results.jsonl` records per-sample scores, milliseconds to first lookup, lookup durations and elapsed
turn time including driver setup and settling. The summary uses nearest-rank elapsed p50 and p95.
With one to three samples these describe only the observed turns. Use a fresh output folder for each run.
Run `npx tsx scripts/test-recall-eval.ts` to check refusal, chained skip, replay rejection and the scripted fixture.
