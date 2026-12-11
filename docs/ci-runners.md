# CI runners: GitHub's, and our own on EC2

Every CI job runs on GitHub's hosted runners. This repository is public, so their minutes cost nothing: December
2026's first eight days billed 136,590 macOS minutes and 324,965 Linux minutes, every one discounted to zero. An EC2
machine costs real money from its first hour. It has to buy speed to be worth it.

This page records what was measured on 2026-12-08, the scripts that put runners on EC2 (`tools/ci-runners/`), and how
to add, remove or tear down that capacity. Nothing in the workflows routes to these runners today.

## Where a UI pull request's time goes

Four UI pull requests on 2026-12-08 took 422 to 627 s from push to the last check. The gate, lint and the Linux UI
suites finished in about 2.5 minutes. The Mac UI suites took the rest. Each of their 18 jobs took 155 to 480 s. About
85 s of that was setup: the dependency cache, the first Electron start and the build. A job also waited up to 267 s for
one of the org's 50 Macs.

## What runs where, and why

Since the later 2026-12-08 test plan, twelve suites that failed 83 times and caught nothing are gone, and 28 that
caught nothing run once a night on main (`NIGHTLY` in `ci-suites.mjs`, `nightly-suites.yml`), not on pull requests or
after merges. Every one of those still silent on 2027-01-05 is deleted. A UI pull request's Macs went from 18 shards to
13, and its Linux shards from 14 to 8, then to 4 and 3 once the rest of that plan landed (below). What follows is the
split as it was measured.

`scripts/ci-suites.mjs` names each UI suite's place. On 2026-12-08 every suite a pull request runs on a Mac was run on
Linux twice: on GitHub's ubuntu-24.04 runner (16 jobs) and on a 32-core EC2 machine (c7a.8xlarge, 8 runners). The two
agreed on 116 of 120 parts, so a failure there comes from the platform, not from chance.

- **Moved to Linux (38 suites).** They passed in both places, each part in 150 s or less, and their checks run there
  rather than skip. Pull requests run them on Linux. Main still runs them on a Mac after every merge, so a difference
  only macOS shows is still caught.
- **Need macOS (46 parts).** They fail on Linux for reasons a Mac doesn't have: ⌘ chords and a finger's touches
  (image markup, the phone's composer, rail and scroll), "this Mac" in host sentences (model connections, the machine
  notice), the Mac's native helpers (window-cover's occlusion, the sleep watch, the device key), and frame timing that
  software GL can't keep (transcript rows, follow, the desk's performance budgets).
- **Pass on Linux, too slowly.** transcript-send-ui (277 s on Linux against 29 on a Mac), orch-ui (260 against 68, since replaced by Node tests),
  session-picker-ui (236 against 76) and image-markup-ui (172 against 30). They stay on the Mac.
- The gate's `MAC_STEPS` and `MAC_PARTS` (`ci-gate.mjs`, the `mac-host` job) use native macOS APIs and stay on a Mac.

With the move, a pull request's Mac share fell from about 215 s of suites per Mac job to about 165, over the same 18
Macs. The Linux share runs in 14 jobs of about 140 s, on runners that start in seconds. The pull request that moved
them (#2099) took 374 s from push to the last check, against 422 to 627 s before.

## The merge queue

`checks.yml` runs on `merge_group` as well, so main can land through GitHub's merge queue. A merge group is checked by
the pull request gate and nothing else: `changes`, `checks`, the gate's 40 shards in `--pr` mode, the Mac's host parts
when the group's paths reach them, and `pr-gate`, the check main requires. The UI suites ran on the pull request and run
again on main after the merge; the benches and long proofs stay main's. The group's paths are what it adds to main
(GitHub's compare of its base and head: its own pull request's and those of every entry ahead of it), so a group of
prose alone runs nothing but `changes` and `pr-gate` and lands in about two minutes. With no queue on main, GitHub sends
no `merge_group` event and none of this runs.

CodeQL here is GitHub's default setup, which never reports on a merge group. A required `CodeQL` status check would
hold every group until its timeout; with a queue, code scanning is required through the ruleset's code scanning rule
instead, which GitHub checks on the pull request before it joins the queue.

The harness bump's lander (`harness-bump-land.mjs`) queues a green bump rather than merging it on a base with a queue,
and regenerates the other bumps once the queued one has landed. `pull_request_merge` queues too (`docs/providers.md`).

Main has landed through the queue since 2026-12-11 (ruleset "main: merge queue"): squash, one pull request a merge, up to
five groups checked at once, a group whose checks fail taken out (ALLGREEN), 30 minutes for its checks to report;
`pr-gate` required there and in branch protection, and CodeQL through the ruleset's code scanning rule. The repository
allows auto-merge because that's how `gh pr merge` and a Mac built before #2216 join the queue: without it they fail
with "Auto merge is not allowed for this repository". The lander tries `enqueuePullRequest` first and auto-merge after,
since GitHub doesn't document which App permission enqueuing needs, and the bot's App holds contents and pull requests.
Merging several pull requests at once waits on two things: the performance job compares with HEAD^1 rather than the
previous main, and `ci-main-watch.mjs` reverts main's tip, which in a batch may not be the change that broke it.

## Shard counts after the test plan (2026-12-09)

Once the test plan's cuts, rewrites and moves had all landed, a UI pull request's suites came to about 770 s on the Mac
and 600 s on Linux. Over 13 Macs and 8 Linux runners that was about a minute of suites a job, and each Mac job spent
about 82 s on setup before its first suite: the dependency cache, the control runtime's build, two Vite servers and a
first Electron start. Two of the Linux jobs held nothing.

The pull request's wall clock is set by `suites-slow`, the smoke flows on one Mac with its CPU slowed four times, which
no split shortens: it ended 214 to 351 s after the push, where the 13 Mac shards ended at 186 to 213 s. A Mac job costs
its setup however little it runs, so the count that keeps the shards inside the smoke job's time with the fewest Macs is
four: about 190 s of suites each, ending about 285 s after the push. Three would end about 350 s, after the smoke job.
Linux's three end before the Macs do.

| Five runs each of one pull request (#2117) | Mac shards | Linux shards | Push to last check, median | Mac shards end, median | Smoke Mac ends, median | Mac minutes, UI suites | Mac minutes, every Mac job | Linux minutes, UI suites |
|---|---|---|---|---|---|---|---|---|
| before | 13 | 8 | 312 s (214 to 351) | 201 s | 312 s | 29.8 | 33.8 | 14.0 |
| after | 4 | 3 | 350 s (318 to 427) | 313 s | 343 s | 17.1 | 27.2 | 11.6 |

The Mac shards ended before the smoke job in four of the five runs after, and with it in the fifth; the smoke job itself
ran slower in those runs, which is most of the later median. "Every Mac job" counts the UI shards, the smoke job and the
gate's `mac-host`, not `suites-moves`, which ran only in the runs after. Their times feed `ci-suites-times.json`.

## The EC2 benchmark (2026-12-08)

| Machine | Work | Result |
|---|---|---|
| GitHub macos-15 (3-core M1 VM) | a pull request's Mac suites: 104 parts | 3,887 s of suites, spread over 18 jobs; each job also spent ~85 s on setup and up to 267 s queued |
| EC2 mac-m4.metal (10-core M4, 24 GB), one runner, 4 suites at once | the same 104 parts | 640 s, plus 46 s of setup with no queue |
| the same, 6 at once | the same | 611 s: the machine is full at about 4 |
| GitHub ubuntu-24.04 | the 70 parts that pass on Linux | 3,533 s |
| EC2 c7a.8xlarge (32 cores, 64 GB), 8 runners | the same 70 parts | 3,244 s: no faster than GitHub's runner |
| GitHub macos-15, one Mac shard a job (18 shards, 5 pull requests) | a pull request's Mac shard | 292 s a job, the median (setup included, queueing not) |
| EC2 mac-m4.metal, the same 18 shards one at a time | the same | 158 s a job, the median: 1.8 times as fast, and no queue |
| GitHub ubuntu-24.04, the pull request gate (40 shards at once) | the gate's parts that run on Linux | about 2 minutes, each shard 80 s (54 s of tests) |
| EC2 c7a.8xlarge, 8 runners, the same 40 shards | the same | 746 s: five rounds of eight, each shard's tests 64 s |
| EC2 c7a.8xlarge, the gate as 8 shards, one a runner | the same | 220 to 409 s a shard |
| GitHub ubuntu-24.04, `checks` (eslint, rules, types) | lint and the typecheck | 55, 55 and 51 s |
| EC2 c7a.8xlarge, the same three at once | the same | 25, 27 and 37 s |
| GitHub ubuntu-24.04, main's `performance` (5 runs) | the decoder and budget rows against the parent commit | 575 to 913 s, 671 s the median |
| EC2 c7a.8xlarge, alone | the same | 765 s |

What that means:

- One M4 host does the work of about 6.3 hosted Macs, with no queue. Shard for shard, one job at a time, it took 158 s
  where GitHub's Macs took 292. To finish a pull request's Mac share in under
  about 4 minutes it needs 2 to 3 hosts. At the day's peak of about 12 pull request runs an hour, 4 hosts would keep
  that time.
- The UI suites are not CPU-bound on Linux. Their time goes to fixed waits and software GL. A bigger Linux machine
  buys nothing over GitHub's free one.
- The pull request gate is fast because GitHub runs its 40 shards at once. One 32-core machine runs 8 at a time, and
  takes three to six times as long. Matching GitHub would take about five such machines, about $65 a day on spot,
  for no gain. Lint and the typecheck run twice as fast on the big machine, but they finish before the gate either way.
- Main's `performance` job, its longest Linux job, took about as long on EC2 as on GitHub. So no Linux EC2 capacity is
  recommended, for the gate or for main.
- Each Linux runner slot needs about 7 GB of memory: two Vite servers of about 3 GB each, plus Electron. Eight slots
  used 56 of the c7a.8xlarge's 64 GB.
- Three suites fail on the EC2 Mac even when run alone, and pass on GitHub's: `test:window-cover` (the occlusion
  notice never comes), `test:recovery-notice-ui` (the page's animations never end) and `test:apex-adopt-ui` (a timeout).
  Two more failed only when suites ran at once on one desktop (`test:quote-reply-ui`, and `test:rail-ui`'s
  store-formats part before it became `test-store-format-words.ts`), because their windows share the screen. Both
  problems need fixing before a Mac pool takes pull requests (apex-adopt-ui and quote-reply-ui were cut on 2026-12-08).

## What it costs

| Option | UI pull request, push to last check | Cost a month |
|---|---|---|
| Before 2026-12-08: GitHub's runners | 7 to 10.5 min | $0 |
| Linux takes what passes there (this change) | about 4.5 min plus Mac queueing at peaks (projected from the measured seconds) | $0 |
| Plus 4 EC2 mac-m4 hosts for the Mac share | about 3.5 min (projected) | ~$3,600 ($1.23 an hour each, billed 24 hours at least) |
| The same on mac2-m2pro / mac-m4pro hosts | about the same | ~$4,560 / ~$5,750 |
| A Linux EC2 machine (c7a.8xlarge spot, ~$0.56 an hour) | no change: GitHub's Linux is as fast | ~$400 if left running |
| The pull request gate on EC2 Linux, as wide as GitHub's (5 machines) | no faster (the gate already ends in about 2 minutes) | ~$2,000 |

Mac hosts are often unavailable. On 2026-12-08, mac2-m2pro, mac-m4, mac2-m2 and mac2 had no capacity in us-east-1,
us-east-2 or us-west-2. The first host found was mac-m4.metal in eu-west-1b.

## The pieces (`tools/ci-runners/`)

- `aws.sh`: makes and removes everything. All of it is tagged `Project=mako-ci` and `Owner=mako-ci-agent`. The machines
  run in a VPC of their own, because the account's default VPC holds other systems. Their security group allows no
  inbound traffic: you reach a machine through SSM, never SSH. The `mako-ci-runner` role can read only `/mako-ci/*`
  parameters and the tags of its own instance. `aws.sh` touches nothing without those tags.
- `linux/`: one Docker container per runner slot, on Ubuntu 24.04 as GitHub's image is. Each slot gets its own ports,
  processes and files, so slots can't collide on the fixed ports the suites use. Before each job, `job-started.sh`
  empties the slot's `/tmp` and home folder. The checkout cleans itself, and the runner kills a job's processes when the
  job ends. `host.sh` is the machine's boot script: it installs Docker, builds the image and starts the slots.
- `mac/`: `autologin.sh` gives ec2-user a logged-in desktop at every start, because Electron's windows need a screen and
  an EC2 Mac boots to its login window. `setup.sh` registers the runner and starts it as ec2-user's launch agent, in
  that desktop session. `job-started.sh` clears Mako's folders and any stray Electron processes before each job.

Runners register with a registration token. `aws.sh` takes the token from GitHub and puts it straight into Parameter
Store (`/mako-ci/registration-token`, SecureString), without printing it. A token lasts an hour, so a machine has to
start within that hour of `aws.sh` running. No GitHub credential that lasts is kept in AWS.

### Public repository: only this repository's own changes

Anyone can open a pull request here, and a fork's pull request runs its own code. A workflow that routes to these
runners must route only pushes and pull requests whose branch lives in this repository
(`github.event.pull_request.head.repo.full_name == github.repository`). Everything else stays on GitHub's runners.

That guard isn't enough on its own, because a fork's pull request runs the workflow files from its own branch, and
those can name the runners' labels directly. The repository asks for approval only from first-time contributors
(`actions/permissions/fork-pr-contributor-approval`: `first_time_contributors`). Before any runner here stays online,
set that to `all_external_contributors`, so a person approves every outside pull request's run first. Until then,
register a runner only while measuring, under a label no workflow names, and remove it afterwards. The benchmark's
runners were removed on 2026-12-08.

## Adding and removing capacity

```bash
tools/ci-runners/aws.sh setup                       # once: role, VPC, security group, budget
MAKO_CI_SLOTS=6 tools/ci-runners/aws.sh linux 1     # one Linux machine (c7a.8xlarge spot) with 6 runners, label mako-linux
MAKO_CI_MAC_REGION=eu-west-1 MAKO_CI_MAC_AZ=eu-west-1b tools/ci-runners/aws.sh mac   # one Mac host and its runner, label mako-mac
tools/ci-runners/aws.sh status                      # machines, hosts and the repository's runners
tools/ci-runners/aws.sh remove i-0123456789abcdef0  # a machine's runners leave GitHub, then it ends
```

A Mac host is billed for 24 hours at least. It can be released only after that, and only once it has finished
cleaning up after its instance (about 90 minutes). `remove` tries to release the host; if it's too early, run
`teardown` later.

To route jobs to the runners, a job's `runs-on` names their label, guarded as above, with GitHub's runner otherwise:

```yaml
runs-on: ${{ vars.MAKO_MAC_RUNNERS && (github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository) && fromJSON(vars.MAKO_MAC_RUNNERS) || 'macos-15' }}
```

Set `MAKO_MAC_RUNNERS` to `["self-hosted","mako-mac"]` to use the pool. Delete the variable to go back to GitHub's
Macs. GitHub queues a job for a label with no runner online and doesn't fall back, so delete the variable before
removing the last machine.

## Budget

The `mako-ci` budget is $300 a month on cost tagged `Project=mako-ci`. It alerts the `mako-ci-budget` SNS topic at
80% of actual spend and at 100% of forecast spend. Subscribe an address with
`aws sns subscribe --topic-arn <the topic's ARN> --protocol email --notification-endpoint <address>`. The account
belongs to an AWS Organization, so the organization's management account must activate `Project` as a cost allocation
tag. Until it does, the budget reads $0. One mac-m4 host for a month is $898, so the budget covers only the benchmark.

## Tearing it all down

```bash
tools/ci-runners/aws.sh teardown    # every mako-ci instance ends, its runners leave GitHub, hosts past 24 h are released
```

Then, once no host is left (`aws.sh status`), delete the rest in each region used:

- the `mako-ci` VPC (with its subnets, route table and internet gateway);
- the `mako-ci-runners` security groups;
- the `mako-ci-runner` and `mako-ci-scheduler` roles and the `mako-ci-runner` instance profile;
- the `/mako-ci/registration-token` parameter;
- the `mako-ci` budget and the `mako-ci-budget` topic.

The benchmark's own Mac ends on a schedule: EventBridge Scheduler (eu-west-1, `mako-ci-mac-bench-*`) terminates its
instance on 2026-12-09 at 11:00 UTC and releases its host at 13:00, with a retry at 15:00. Each schedule deletes
itself after it runs.
