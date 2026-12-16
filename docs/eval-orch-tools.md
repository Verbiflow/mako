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
