import type { GuideSection } from "./environment-guide-choices.js"
import { RECIPE_PATH } from "./thread-recipe.js"

/**
 * How an agent sets up, or repairs, a project's recipe. Served by the
 * `recipe_save` tool's guide.
 */
export const ENVIRONMENT_GUIDE = `# Setting up this project's recipe

Mako runs many agents at once, each in its own Thread, usually in the Thread's own worktree: a Git worktree on a branch of its own, beside the main checkout the user works in. Your job: make every Thread able to start this project's app and pass its checks side by side with the others, with the least change to the project. You write one small recipe and save it in Mako with recipe_save, as a draft only your Thread runs. Once it works, recipe_publish proves it and publishes it: every Thread of this project uses it from its next start, on every branch, with nothing to commit or merge.

The recipe is how every agent starts the app and checks a change, many times a day, and each one waits for it. So make starting the app and each check as fast as the project allows: a few seconds to start, and checks that report in about a minute (quick) and a few minutes at most (full). What the user asks for comes first: if they want a step in every start or check, it goes in, even if it's slow. Otherwise, speed wins.

## What each Thread already has

- Ten ports of its own: MAKO_THREAD_PORT is the first, MAKO_THREAD_PORTS says how many.
- A hostname of its own, such as fix-login.thread.localhost, with its own cookies. MAKO_THREAD_URL is http://<host>:<first port>.
- A build cache every Thread of the project shares: MAKO_BUILD_CACHE_DIR. Cargo builds into it (CARGO_TARGET_DIR) unless the recipe sets a target, so every worktree builds incrementally from the others' output. Builds run in the checkout, never in a copy of it; a second copy, when one is truly needed, is \`git clone --shared\` from the main checkout.
- A scratch folder outside the checkout: MAKO_THREAD_SCRATCH_DIR. Packaged apps, test homes, benchmark worlds and generated outputs go here. Remove your own temporary files when finished. Automatic cleanup depends on retention settings. A .keep file in the scratch root protects it.
- A small artifact folder: MAKO_THREAD_DATA_DIR, for what someone reads afterwards (screenshots, reports, proofs). Never a copy of the checkout or a build.
- App state stays in MAKO_APP_DATA_DIR and recipe {data}, shared by Threads using the same app. Changing the agent artifact path does not move existing app data.
- The app_* tools on Mako's mako server. Mako runs the recipe's processes outside your shell, so they survive your turn and a Mako restart, and it stops their whole process tree.

## 0. Is there a recipe already?

Call app_status with recipe: true first. Its recipe section says where the recipe comes from and shows what it says.

- If the recipe is ready, start the app (step 5). If it works, you're done: say so and stop. Don't rewrite a recipe that works.
- If it's broken or doesn't work, repair it. Start from what it says, keep what works, change only what's wrong, and save it again.
- A recipe committed with the project (${RECIPE_PATH}) is used when Mako has none saved, once the person approved its commands as they're written; app_status says when it waits for that. The person approves it on the card above the composer, or recipe_approve does on full access. Saving a recipe of your own in Mako puts yours first; below full access each draft you save waits for the person's approval the same way before it runs, even in this Thread.

Changing a working recipe for a change of your own, such as a new install step, a renamed script, a new port or value, or a new ignored file the app reads (a new env file goes in carry), doesn't need this whole guide: take the recipe app_status with recipe: true shows, edit it, pass the whole of it to recipe_save, try it with app_start restart: true, then recipe_publish. Do it in the same turn as the change, so the next Thread doesn't start from a stale recipe.

## 1. Learn how the project runs from what it already has

Read in this order, and stop once you know the install, start and check commands:

1. A recipe for another tool: .conductor/, conductor.json, .capy/setup.json, replicas.json, .hoplite/settings.json, .cursor/environment.json, .devcontainer/, compose files, a Procfile. Start from its commands.
2. CI configuration, such as .github/workflows. It runs from a clean machine, so its install and test steps are the real ones.
3. README, CONTRIBUTING and AGENTS.md; package scripts, Makefile, justfile.

## 2. Find what two copies would fight over

Search the code. Don't guess.

- Fixed ports: listen( calls, port: settings, numbers like 3000, 5173 and 8080. A port the system picks (port 0) never collides; leave it alone.
- Fixed places for data: app data folders, profiles, SQLite files, ~/Library/Application Support/<app>, ~/.config/<app>, caches, sockets, lock and pid files, single-instance locks.
- What a desktop or mobile app registers for the whole machine: URL schemes and file types, login items, keychain entries, notification permissions, an app ID or bundle ID the system treats as one app. And a device simulator or emulator, which every copy would share unless each gets its own device.
- Docker Compose: published ports ("5432:5432") and container_name collide. Compose names everything else after its project, which defaults to the folder's name, so Threads sharing a folder share one stack.
- Outside services: databases, queues, email, payments, OAuth, production APIs. For each, how does a developer's copy reach it today?
- Credentials: which files Git ignores hold them (.env files, key files, a service's own env file), found by name and from the code, an .env.example or the README. Never open one to look. And whether the project has a way to run without them, such as a local or mock mode.

### And what a new worktree lacks

A new worktree has only what Git checks out. Everything Git ignores stays in the main checkout unless the recipe brings it, and the app usually needs some of it: env and key files, local settings, installed packages, downloaded models or fixtures. Without them a new worktree's app won't start, or its agent copies files by hand. Most projects need carry or setup, or both.

1. Call worktree_status with ignored: true. It lists the main checkout's ignored paths, folding big folders into folder/**, without reading any of them.
2. Give each one a place:
   - The app, its checks or an agent reads it, and a Thread may change it, such as an env file or a local settings file: carry, copied.
   - The project's install makes it, such as node_modules, vendor or Pods: a setup step running that install, with the lockfiles as inputs and the folder in outputs. A new worktree then links the main checkout's packages instead of installing.
   - Large and only read, such as recordings, models or fixtures the tests read: carry with link.
   - The main checkout's own on purpose, such as production or staging keys an agent mustn't use: leave.
   - Made by a build, a run or a test, such as dist, .next, logs, caches or coverage: nothing. Each worktree makes its own.
3. recipe_save says which credentials files and dependency folders a new worktree still wouldn't get. Give each one a place before you publish. recipe_publish proves the recipe in your own checkout, which may already have them, so it can't catch one you missed.

## 3. Fix each collision on the lowest rung

Note which rung each fix used.

1. Wrap: map Mako's values to names the app already reads, in "values", such as PORT, DATABASE_URL, or a data-folder or profile variable. For Compose, COMPOSE_PROJECT_NAME set to {thread}, and a published port read from a variable, such as "\${DB_PORT:-5432}:5432" with DB_PORT set to {port+2}.
2. Configure: pass the app's own flags in the command, reading Mako's values the way any shell command does, such as --port "$PORT" with PORT set to {port} in values. Mako fills in placeholders only in values and ports, never in a command, and recipe_save refuses one written there.
3. A small change to the project, only when the app can't take a port or folder from outside. Keep today's behavior as the default, so nothing changes for anyone not using Mako, for example \`port: Number(process.env.PORT) || 5173\`. Say what the change buys.
4. Take turns: when nothing else works, set "oneAtATime": true. One copy runs on this Mac at a time, so a process may keep its fixed port; a start while another Thread has it running is refused and names that Thread. Say plainly what's shared.

## 4. Save the recipe

Pass it to recipe_save as the recipe, with a one-line reason. Mako checks it against this Thread's ports and this checkout's folders, and refuses it with the reason if it can't run. It's saved as a draft: a new version only your Thread runs, so you can try it and save again as often as you need. Its reply says what changed from what your Thread ran, which of the project's other checkouts publishing reaches, and how long each check took when it last ran, against the targets above. Every version is kept with who saved it, why, and its proof.

\`\`\`json
{
  "values": { "PORT": "{port}", "APP_URL": "{url}", "API_URL": "http://{host}:{port+1}" },
  "processes": {
    "web": { "command": "npm run dev", "port": "{port}" },
    "api": { "command": "npm run api", "port": "{port+1}", "cwd": "server", "values": { "HOME": "{data}/home" } }
  },
  "checks": { "quick": "npm run typecheck && npm test", "full": "npm run e2e" },
  "setup": [{ "command": "npm install", "inputs": ["package-lock.json"], "outputs": ["**/node_modules"] }],
  "carry": ["config/dev.local.json", ".env.local", "server/.env", { "path": "fixtures/recordings", "link": true }],
  "leave": ["server/.env.production"],
  "verify": { "check": "Open {url}, sign in with the seeded user, and see the inbox list load." }
}
\`\`\`

The fields:

- values: names the app reads. Mako sets them in every agent's shell and in every process, and every command reads them from there, as "$PORT".
  - The placeholders are {port}, {port+N} (N up to 9), {host}, {url}, {data} and {thread}, here and in a process's port and values only. {thread} names this app, for a profile, database, branch or Compose project name: lowercase letters, digits and hyphens, at most 36 characters, so quote it where a hyphen needs quoting. Threads that share a checkout share its app, so they get the same values. What the app keeps under a {thread} name, such as a database or a profile folder, outlives the Thread unless the recipe's cleanup removes it, so a recipe that names one needs a cleanup; recipe_save says when it's missing.
  - PATH, HOME, SHELL, USER, TMPDIR and PWD can't be set here, because the agent's own shell needs them.
  - MAKO_THREAD_* and MAKO_CONTROL_* are Mako's own. The project's own MAKO_ names are fine.
- processes: what runs the app, as the project's own commands. Names are lowercase letters, digits and hyphens.
  - "cwd": a folder in the checkout to run in; the checkout's root when left out.
  - "port" is {port} or {port+N}. The process counts as running once that port answers.
  - A fixed port, such as "5432", only with "oneAtATime": true.
  - A process can set its own values, including HOME, TMPDIR or XDG_* for an app with no data-folder setting.
  - "ready": a command that succeeds once the process can serve, for a process whose port answers before it's ready (a database in Docker) or that has no port (a worker, a desktop app). Mako runs it every half second while the process starts, and the process counts as running once it passes. Use the tool's own readiness command, such as pg_isready -h 127.0.0.1 -p "$DB_PORT", or a check of the app's log or health endpoint. Leave it out when the port is enough.
- targets: only for a project that builds several things that run differently, such as web, desktop and ios. Each names the processes it needs, and can have its own full check and verify:
  "targets": { "web": { "processes": ["api", "web"] }, "desktop": { "processes": ["api", "desktop"], "full": "npm run e2e:desktop" } }.
  app_start (with restart too) and app_check take a target. The first target is what a start without one runs, so put the one most work needs first. A project that builds one thing has no targets.
  A desktop or mobile app beside a web app or a server it loads is such a project, even when one needs the other: the web target runs without the desktop app, so an agent changing a page doesn't open a window at every start, and the desktop target runs both. Each target's verify proves that target.
- checks.quick: what an agent runs after an edit, with no running app: typecheck and lint, and unit tests if they take seconds. About a minute at most.
- checks.full: that the running app works, such as a smoke test or a short end-to-end test against it. Mako starts the app first. A few minutes at most.
- Steps: a check that runs several tools names each as a step instead of chaining them with &&, such as "quick": [{ "name": "typecheck", "command": "npm run typecheck" }, { "name": "lint", "command": "npm run lint" }]. Mako runs them in order, times each, and stops at the first that fails; the result names that step and gives its output alone, and app_check with steps ["lint"] runs only that one again. Steps that don't depend on each other can each say "parallel": true to run at the same time as the steps beside them that say so too, at most three at once, which makes the check about as long as its slowest step. Leave it off steps that share build output, such as two suites that build into one folder, or a step that needs another's build. Steps don't give a check more time: the limits above are for the whole check. A check of one tool stays one command. A target's full check and verify.run take steps too.
- Never in a check, unless the user asks: packaging or release builds, installing the app, a test suite that takes many minutes, or anything only one change or one Session needs. An agent runs those in its own shell when its work needs them. A check is shared by every Thread, so never change it for one task.
- Checks, setup and refresh steps run in the checkout's root. For a subfolder, start the command with cd <folder> &&, and give a step's inputs and outputs from the root too.
- setup: install in a new worktree, and catch up after the branch moves. Each step runs again only when one of its inputs changes. Only add it if a new worktree can't start without it. A cloud project's snapshot is built with its base steps, so a cloud Thread starts with them done. Recipes written before it had this name say "prepare", which reads the same; write "setup", and never both.
  - Use the command a developer runs after pulling, in the project's own tool: npm install, pnpm install, bun install, uv sync, bundle install, cargo fetch. Never a clean reinstall (npm ci, or deleting what it installs first): it throws away what a new worktree was given.
  - inputs: the files the step reads, usually the lockfiles. A folder counts only the files Git tracks or would track there.
  - outputs: what the step writes, as paths or patterns (* stays in one folder, ** crosses folders), such as **/node_modules. A new worktree gets them from the main checkout when its inputs are the same there, so the step doesn't need to run, or only catches up. List only what still works in another folder. Never a Python virtual environment (.venv): it names its own folder, so a copy quietly runs the main checkout's code, and Mako refuses it; uv sync makes one from its cache in well under a second anyway.
  - link: outputs link by default, and recipe_save writes "link": true for a step that doesn't say. A new worktree's output folder is then a folder of its own whose entries link to the main checkout's: under a second, where a clone of every file takes about a second per 60,000 files, per Thread. A node_modules folder links package by package, and the project's own packages (npm, pnpm or Yarn workspaces) and caches such as .vite stay the worktree's own.
  - Nothing may write into linked outputs, since a write goes through the links into the main checkout's, for every Thread. Mako gives the worktree its own copy before its own setup step runs there, and an agent calls app_own_packages before installing or changing a dependency; every agent in such a worktree is told. Set "link": false, so each worktree gets a clone of its own, for outputs that something writes into after the step: a build cache such as Rust's target/ or Next's .next, which every build rewrites (Cargo keeps a cloned target/'s dependencies and rebuilds only the project's crates). Set it too for packages a tool won't follow out of the project, such as Next.js with Turbopack ("couldn't find the Next.js package"). recipe_publish fails when anything writes through a link while it proves the recipe, and names what changed.
- carry: files and folders Git ignores that a worktree gets from the main checkout before its agent starts: a local settings file, env files such as .env.local or server/.env, a folder of fixtures or models. Paths or patterns.
  - Each is copied, so the worktree has its own to change as it likes. That's right for anything a Thread may write, such as a settings or env file.
  - { "path": "fixtures/recordings", "link": true } links it instead: the worktree uses the main checkout's, so it costs nothing however large it is, and a write into it changes the main checkout's for every Thread. Link only what nothing writes into: not the app, its tests, or an agent. recipe_save counts each copied folder and says when linking it would save each new worktree time; recipe_publish fails when anything writes through a link while it proves the recipe.
  - Only files Git ignores. Everything Git tracks comes with every checkout, on its own branch, so recipe_save refuses to link it; to read the main checkout's copy of a tracked file, read it at the main checkout's path.
  - Env and key files are carried like any other file; Mako brings them as they are, and nobody opens them, you included (section 6).
  - Existing worktrees catch up at their next app start or check, and their own files are never overwritten.
- leave: credentials files or dependency folders Git ignores that new worktrees go without on purpose, such as "server/.env.production". Paths or patterns. Mako stops pointing them out as missing, to you when you save and to agents in worktrees.
- oneAtATime: true for an app whose fixed port, local database or Docker stack copies can't split (rung 4 above).
- exclusiveChecks: ["full"] for a check that must run alone on this computer, such as a suite that takes the machine's memory: it waits for every build slot and holds them all. Leave it out otherwise.
- verify: how a new version of the recipe is proven before every Thread gets it (section 5). The recipe's own, or one per target.
- places: what differs between this computer ("local") and a cloud machine ("cloud"), inside the one recipe, never a second one. A place has its own values (each replaces the shared value of its name, such as an APP_URL or a database address) and patches of the recipe's processes (only the fields that differ, such as { "web": { "command": "xvfb-run npm run desktop" } }); it never adds a process, and the processes, checks and version stay the same in every place. Leave it out when nothing differs: a recipe runs in the cloud as written wherever it can.
- platform, on a process: "linux", or "mac" for one that needs a Mac with its screen, such as a desktop app; any computer when left out. A place that can't run a process doesn't start it, and a target that needs one says why instead of starting part of itself.
- refresh: fast steps run at each start, before a Thread's app starts here and as a cloud machine opens its checkout or wakes from a pause, such as applying new migrations or regenerating code after the branch moved: [{ "name": "migrate", "command": "npm run db:migrate" }]. Each has a name and a command, and "timeoutSeconds" (300 when left out). A failed step is said with its output and the app starts anyway, so keep each one quick and safe to run again. Leave it out when nothing needs bringing current.
- phase, on a setup step: "base" (the default) for installs, which get no secrets and no Thread values, so a cloud project base can be built from them ahead of any Thread; "thread" for what needs them, such as migrations and seeding.
- secretNames: the secrets the app reads from its environment, by name, such as ["E2B_API_KEY"], never their values. On this computer the files in carry meet them; a cloud machine gets them from the account it works for, and a cloud start that would lack one says which before it starts.
- cleanup: a command that undoes what a Thread's app leaves outside its checkout, run in the worktree when the worktree is removed, with the Thread's values and its processes' own (a name two processes set differently is left out): its containers' volumes (docker compose down -v, with COMPOSE_PROJECT_NAME set to {thread}), its own database (dropdb), its simulator device. Only what's the Thread's own; never anything shared. A stop needs no cleanup: Mako stops every process the app started.
- Nothing else comes from the main checkout: without carry and outputs, a new worktree has only what Git checks out.
- worktree_status with ignored: true lists ignored paths in the originating main checkout, without reading their values. worktree_bring brings the recipe's carry into this Thread's existing worktree now, or takes entries such as [{"path":"config/dev.local.json"}] for a one-off need without changing the recipe; "link": true shares one with the main checkout instead. Bringing an entry that's linked here without link makes it this worktree's own, so you can change it here alone; other existing files stay untouched. Use setup outputs for dependency folders that need matching inputs.

Keep it small, and name the project's own scripts. Add a script to the project only when none exists. Nothing Mako-specific goes inside a command, so every command still works without Mako.

Publishing reaches every Thread of the project, including ones on other branches. Saving doesn't: only your Thread runs a draft. The tools below run your draft, so if something fails, fix it and save again.

## 5. Try it with the tools, not by hand

Never run the app with & or nohup in your own shell. Use the tools, so it stays this Thread's. That's for the app's own processes. A helper server only a test needs is started and stopped by that test, not added to the recipe.

1. Call app_status: the recipe is ready, and the values resolved as you meant. If it has carry or outputs, saving it said what each found in the main checkout, what copying it costs each new worktree, and what links share; check that's what you meant, and link or copy as it suggests where nothing writes, or where something does.
2. Call app_start: every process is running, on its port if it has one. If one isn't, call app_logs, fix the cause, and try again.
3. Show that this copy is the one running. An app with a URL: fetch it at MAKO_THREAD_URL, or at 127.0.0.1 on its port, from your shell, and check that it's this copy answering, such as the page title or a health endpoint. An app without one, such as a desktop or mobile app, a terminal program or a worker: its log (app_logs) shows it started with this Thread's values, such as its data folder, or look at it through Mako's computer control.
4. Show it keeps out of the way, with app_status probe: true while it runs:
   - listening: every port is inside this Thread's block; one with a note is a fixed port a second copy would fight over.
   - connectsTo: each local service it uses, with who runs it. A service another Thread's copy uses too is shared, so the copy needs its own database, namespace or prefix there (section 6).
   - writing and changedFolders: nothing of the project's in the usual data folder or profile, such as ~/Library/Application Support/<app>. Other apps write to these folders too; look for this project's names.
5. Call app_check "quick", then app_check "full" if the recipe has one. Each result says how long it took; if the start or a check is slower than the targets at the top, make it faster, or tell the user what it costs.
6. Call app_stop, then app_status with probe: true again: nothing is listening, and leftovers is empty. A leftover is a process the app left behind, such as a daemon it started, which the next copy would find.

### Publish it

Call recipe_publish. Mako proves the draft on your Thread's copy: it stops the app, installs what's due, starts every process the recipe (or every target) needs and waits until each is ready, then runs each verify.run. If the recipe has a verify.check, Mako then says what to check; you check it on the running copy, and call recipe_publish again with checked: whether it passed and, in a sentence or two, how you saw it. A pass publishes the version. A failure leaves it your draft, with the failing step and its whole output; every other Thread keeps the published version. The proof runs once per version, never again until the recipe changes. If another version was published after yours was made, Mako says what it changed; make your change on top of it and save again.

To go back to an earlier version, such as when a published change broke the app, app_status with versions: true lists the recent versions with why each was saved and whether it was proved. Call recipe_save with that version's number as version instead of a recipe, and a reason, then recipe_publish. It comes back as a new draft with the next number and is proved like any other; the history keeps every version as it was.

### What verify is for

verify proves that the recipe runs the app correctly: that a Thread's copy installs, starts, and does the one thing that shows it works, with this Thread's values. It's about the recipe, not the project's code. Keep it to that, and keep it short:

- A check (verify.check): what the publishing agent goes and sees for itself, as a scenario in a sentence or two, such as "Open {url}, sign in with the seeded user, and see the inbox load", or "Launch the desktop app and see the main window show this Thread's data folder in Settings". The agent checks it however it can: through Mako's computer control, the app's logs, a request from its shell. This is the choice unless the project already has a command that proves it, and suits any app, with or without a URL. {url}, {port}, {host} and {data} are filled in.
- A command (verify.run): only a command the project already has that proves the same thing by itself, such as its smoke test or a health endpoint it serves. It runs against the started app and passes on exit 0. Seconds, a minute at most. Don't write a script or a curl for verify, and don't copy checks.full into it: write what to see as a check instead, and see it yourself when you publish.
- None: leave verify out when the user says the app needs none. Mako still proves that the draft installs and every process comes up.

Never put a whole test suite, an end-to-end suite or a build in verify unless the user asks: they're slow, they test the code rather than the recipe, and a suite nobody maintains fails for reasons that have nothing to do with the recipe. checks are where tests go, for agents checking their own changes. Choose one verification for the app, or one per target, not one per feature.

After publishing, agents run a check when it covers what they changed, not as a ritual every turn.

## 6. Outside services

Give each service its mode in one plain sentence: its own copy per Thread, shared, or read-only.

- Sharing is a fine answer when the project wants it.
- When a service is shared, write the one rule agents follow, such as "only touch rows you created".
- Ask the user only when your choice changes where real data goes, for example agents writing to a production database today.

### A database of its own per Thread

When copies would change each other's data, give each Thread its own database with one of these, whichever fits how the project already runs its database. Mako runs no database server; the project's own does the work.

1. The project's own local server, a database per Thread. Name it for the Thread in values, such as DATABASE_URL set to postgres://localhost:5432/app_{thread} (and DB_NAME to app_{thread} if the project's scripts want the name), and make it with the project's own setup or migration script, run as a setup step whose inputs are the migrations. Copying a prepared database is fastest: Postgres's createdb -T app_template makes one in milliseconds, though nothing may be connected to the template while it's copied. Elsewhere, create it and run the migrations.
2. A database in Docker Compose: COMPOSE_PROJECT_NAME set to {thread} gives each Thread its own containers and volume, with the published port on a Thread port (rung 1 above). A container_name in the compose file defeats this, so remove it or take turns. Run Compose as one of the recipe's processes, in the foreground, such as "db": { "command": "docker compose up db", "port": "{port+2}", "ready": "docker compose exec -T db pg_isready" }, never with -d: then stopping the app stops its containers, and the volume stays for the next start. Docker answers on the published port a few seconds before the database inside is ready, which is what "ready" is for. A cleanup of docker compose down -v removes the Thread's volume when its worktree goes.
3. A hosted database that branches, such as Neon, Supabase or PlanetScale: a branch named for the Thread, made by the provider's own CLI in a setup step, with DATABASE_URL pointing at it. Neon makes a branch in about a second. Ask the user first: it needs the CLI signed in and may cost money.

Several services can share one server this way. A queue or workflow server (Temporal, Redis) needs a namespace, prefix or database number per Thread too, or one copy's workers take another's work.

### Credentials

Every project that reads credentials gets the same treatment:

1. List them in carry, by file and never by value, copied rather than linked, so a Thread that changes one changes only its own. Mako copies them into each new worktree; never open, print or copy one yourself.
2. If the project can also run without them (a local, isolated or mock mode), say so and ask the user which every Thread should run: with the credentials copied in, against what they reach, or without them.
3. If a file the app needs is missing from the main checkout, name it and the variables it needs, and ask the user to create it there. Never ask them to paste a value.

## 7. Stop and ask

Ask before any of these:

- A secret: never read .env values or any credentials file. Name the file or variable the app needs; the user puts it in the main checkout's file.
- A paid service.
- A change bigger than a small one.
- sudo, or installing anything globally.

Never write to production data, delete data, or stop a process you didn't start.

## 8. Finish

1. The recipe needs no commit: it's published in Mako. Commit any small change to the project on this Thread's branch.
2. Tell the user in full, plain sentences, not fragments, someone who hasn't read the code:
   - what every Thread now gets;
   - what stays shared, and the rule for it; each database's pattern;
   - the credentials files every Thread gets copied, and what the app needs them for; what's left to the main checkout, and why;
   - anything linked rather than copied, and why nothing writes there;
   - what each Thread's cleanup removes when its worktree goes, or why it needs none;
   - each change to the project, which rung it used, and what it buys; fixes to things that were already broken, separately;
   - the proof: the version published, the processes that ran and their ports, and how it was verified.
3. If you changed the project, say that other branches run the recipe without that change until it's merged, and what that means for them, such as two copies still sharing one port. Offer to merge or open a pull request; the user decides.
4. If the user wants teammates to get the recipe through Git, write the same recipe to ${RECIPE_PATH} and commit it too. Offer this; don't do it unasked.

If something needs human eyes, such as a sign-in flow you can't complete or a visual change, you may ask the user to try it on the running app. That's optional, never a gate.
`

export { GUIDE_CHOICES, type GuideSection } from "./environment-guide-choices.js"

/** The guide's sections in order: the name recipe_save's guide takes, the heading it opens with, and one line on what it holds. */
export const GUIDE_SECTIONS: readonly { name: GuideSection; heading: string; about: string }[] = [
  { name: "thread", heading: "## What each Thread already has", about: "the ports, host, data folders and app_* tools every Thread gets" },
  { name: "existing", heading: "## 0. Is there a recipe already?", about: "start from app_status; keep a recipe that works, repair one that doesn't" },
  { name: "learn", heading: "## 1. Learn how the project runs", about: "where to find the install, start and check commands" },
  { name: "collisions", heading: "## 2. Find what two copies would fight over", about: "ports, databases, files, services; and what a new worktree lacks (carry, setup, leave)" },
  { name: "fixes", heading: "## 3. Fix each collision on the lowest rung", about: "the ladder of fixes, from values to oneAtATime" },
  { name: "save", heading: "## 4. Save the recipe", about: "an example recipe and every field: values, processes, targets, checks, setup, refresh, carry, leave, verify, places, cleanup" },
  { name: "try", heading: "## 5. Try it with the tools", about: "app_start, app_check, recipe_publish and what verify is for" },
  { name: "services", heading: "## 6. Outside services", about: "a database per Thread, and credentials, which nobody opens" },
  { name: "ask", heading: "## 7. Stop and ask", about: "what needs the user first" },
  { name: "finish", heading: "## 8. Finish", about: "what to tell the user once it's published" },
]

/**
 * What recipe_save's guide returns: with no section, the guide's opening and an
 * index of its sections; with one, that section whole; with "all", the
 * whole guide.
 */
export function guideText(section?: GuideSection | "all"): string {
  if (section === "all") return ENVIRONMENT_GUIDE
  const starts = GUIDE_SECTIONS.map(({ heading }) => {
    const at = ENVIRONMENT_GUIDE.indexOf(`\n${heading}`)
    if (at < 0) throw new Error(`The recipe guide has no section "${heading}".`)
    return at + 1
  })
  if (section) {
    const index = GUIDE_SECTIONS.findIndex(({ name }) => name === section)
    return ENVIRONMENT_GUIDE.slice(starts[index], starts[index + 1] ?? ENVIRONMENT_GUIDE.length).trimEnd()
  }
  // `about` as written: it may open with a tool's name (app_start), which a capital would misname.
  const index = GUIDE_SECTIONS.map(({ name, heading, about }) => `- ${name}: ${heading.replace(/^#+ /, "")} (${about})`)
  return [
    ENVIRONMENT_GUIDE.slice(0, starts[0]).trimEnd(),
    "## Sections",
    `Call recipe_save with guide set to a name below for its text, in order when setting up from nothing, or guide "all" for the whole guide. A small change to a working recipe needs only "existing" and "save".`,
    index.join("\n"),
  ].join("\n\n")
}
