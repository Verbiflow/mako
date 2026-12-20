<p align="center">
  <img src="mako-icons/dark/logomark-1024.png" width="72" alt="" />
</p>

<h1 align="center">Mako</h1>

<p align="center">
  A single workspace to run all your coding agents.<br />
  Claude Code, Codex, Cursor, Grok, Devin, OpenCode and Antigravity, on your Mac, in the cloud and on your phone.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/macOS-Apple%20silicon-black" alt="macOS on Apple silicon" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Elastic%202.0-black" alt="Elastic License 2.0" /></a>
</p>

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/images/hero-light.png" />
  <img src="docs/images/hero-dark.png" alt="Mako: the rail of Threads on the left, an Apex and its twelve Fins in the middle, its overview on the right" />
</picture>

## Every agent in one place

<table align="center">
  <tr>
    <td align="center" width="100"><img src="docs/images/harnesses/claude.svg" width="40" height="40" alt="" /><br /><sub><b>Claude&nbsp;Code</b></sub></td>
    <td align="center" width="100"><img src="docs/images/harnesses/codex.svg" width="40" height="40" alt="" /><br /><sub><b>Codex</b></sub></td>
    <td align="center" width="100"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/harnesses/cursor-dark.svg" /><img src="docs/images/harnesses/cursor-light.svg" width="40" height="40" alt="" /></picture><br /><sub><b>Cursor</b></sub></td>
    <td align="center" width="100"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/harnesses/grok-dark.svg" /><img src="docs/images/harnesses/grok-light.svg" width="40" height="40" alt="" /></picture><br /><sub><b>Grok</b></sub></td>
    <td align="center" width="100"><img src="docs/images/harnesses/devin.svg" width="40" height="40" alt="" /><br /><sub><b>Devin</b></sub></td>
    <td align="center" width="100"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/harnesses/opencode-dark.svg" /><img src="docs/images/harnesses/opencode-light.svg" width="40" height="40" alt="" /></picture><br /><sub><b>OpenCode</b></sub></td>
    <td align="center" width="100"><img src="docs/images/harnesses/antigravity.svg" width="40" height="40" alt="" /><br /><sub><b>Antigravity</b></sub></td>
  </tr>
</table>

Each conversation is a Thread. Pick the agent, model, effort and account for each Thread, and switch mid-conversation.
Mako runs the agent CLIs you already have, signed in with your own accounts. It also lists the sessions you started
in a terminal, so you can pick them up here.

<p align="center"><img src="docs/images/agents.png" width="460" alt="The model picker listing every installed harness and its models" /></p>

## Orchestration

Make a Thread an Apex and give it an area of work. It starts Fins, each a Thread of its own, on whichever agent and
model suit the job: Claude on one, Codex on the next, in parallel, each on its own branch and worktree, on this Mac,
in the cloud or on another of your machines. It waits on their pull requests and CI, and brings you only what needs
you: a command to approve, a question to answer, a pull request to merge.

<p align="center"><img src="docs/images/fins.gif" width="720" alt="Approving a Fin's command and answering another Fin's question from the Apex" /></p>

## Computer and browser use

Agents drive your browser and your Mac's apps through one JavaScript API. They read a page or a window as an outline
of what's on it, act on what they found, and take screenshots and recordings. They work in your signed-in browser
tabs, so there's nothing to log in to again, and you watch each Thread's tab or window live in its Control panel.

Every agent gets the API as the `mako-computer` MCP server and the `mako-control` CLI. On your other machines it also
runs commands, moves files, forwards ports and drives the browser there, asking you on that machine first unless the
Thread has full access.

<p align="center"><img src="docs/images/control.gif" width="760" alt="An agent fills in a settings form in the browser while its Control panel shows the tab live" /></p>

## Cloud and remote

Start a Thread on Mako Cloud, another Mac or your own Linux machine, or move one there in the middle of the work and
bring it back. The worktree and every agent's session go with it, and cloud Threads keep going while your Mac sleeps.
Sign in and the same Threads are on your phone and in any browser.

<p align="center">
  <img src="docs/images/move.gif" height="420" alt="Moving a Thread from this Mac to the cloud" />
  &nbsp;
  <img src="docs/images/phone.png" height="420" alt="The same Threads on a phone" />
</p>

## Usage across every agent

See how much of each account's limit is left, for every agent, in one place, and what your agents cost at API
prices, day by day and by model. Add several accounts to an agent; when one runs out, switching to the next is one
click.

<p align="center"><img src="docs/images/usage.png" width="620" alt="Settings, Usage: Claude Code's 5-hour, weekly and Opus limits across two accounts, and 30 days of spend by agent" /></p>

## Share a Thread

Share a Thread as a live, read-only link: anyone with the link, or only the people you add. They watch it update as
the agent works, on a phone or in any browser, with keys and home-folder paths hidden. Stop sharing and anyone
watching is cut off at once.

<p align="center"><img src="docs/images/share.png" width="720" alt="The Share panel with a link for two people, beside the shared Thread on a phone" /></p>

## API and MCP

Start, follow, steer and stop runs from code. A run is an ordinary Thread, in the cloud or on one of your machines
that turns on Accept API runs. Start one with `POST /v1/runs` and read what it does as Server-Sent Events
([run events](docs/run-events.md)). Make a key in Settings › Integrations › API keys:

```bash
curl https://api.runmako.co/v1/runs \
  -H "Authorization: Bearer $MAKO_API_KEY" -H "Content-Type: application/json" \
  -H "Idempotency-Key: $(uuidgen)" \
  -d '{"prompt": "Fix the flaky login test", "repo": "acme/web", "deliver": "pr"}'

curl -N https://api.runmako.co/v1/runs/$RUN/events \
  -H "Authorization: Bearer $MAKO_API_KEY"
```

Or let another agent hand work to Mako. The `mako-external` MCP server works from Claude Code, Cursor, Codex,
VS Code, ChatGPT and Claude.ai, and signs in with OAuth ([setup for each](https://runmako.co/docs/mcp)):

```bash
claude mcp add --transport http mako-external https://api.runmako.co/mcp
```

MCP servers go the other way too: add one once in Mako and every agent gets it. A server's keys stay in Mako and
never reach the agents' own config files ([more](docs/mcp.md)).

<p align="center"><img src="docs/images/api-mcp.png" width="620" alt="Settings: an MCP server added for every harness with its Authorization header kept in Mako, and a machine that accepts API runs" /></p>

## Your look

Pick a look, in light or dark. Ask an agent and it makes you a new one.

<p align="center"><img src="docs/images/looks.gif" width="720" alt="Cycling through Mako's looks" /></p>

## Also

- Changes, diffs, commits and pull requests beside the conversation, with CI checks and reviews.
- Rewind to any prompt, files included.
- Automations: saved prompts that run as Threads on a schedule, on a commit or by hand.
- Each Thread runs its app on its own ports, so parallel agents don't collide.
- A terminal dock whose shells survive restarts.

## Install

On an Apple-silicon Mac:

```bash
curl -fsSL https://github.com/Verbiflow/mako/releases/latest/download/install-macos.sh | bash
```

Apple hasn't signed this build. The [installer](scripts/install-macos.sh) checks the download against its published
checksum and clears quarantine on Mako.app alone. [More on that](docs/macos-release.md).

To run the latest code, build from source with Node.js 24 and Git:

```bash
git clone https://github.com/Verbiflow/mako.git && cd mako
npm install
npm run desktop
```

You need at least one agent CLI installed. Mako is alpha and changes every day; if something breaks,
[open an issue](https://github.com/Verbiflow/mako/issues).

## Read more

- [How each agent runs](docs/providers.md) · [Access, approvals, Fins and Apexes](docs/access-and-steering.md)
- [Devices and moves](docs/device-network.md) · [Your own Linux machine](docs/linux-device.md) · [Windows](docs/windows.md)
- [Browser and computer control](docs/browser-and-computer-control.md) · [Its API](docs/local-control-api.md)
- [Run events](docs/run-events.md) · [MCP](docs/mcp.md) · [mako-external](https://runmako.co/docs/mcp)
- [Architecture](docs/architecture.md) · [Development](docs/development.md) · [Contributing](CONTRIBUTING.md)

## Privacy

Mako sends anonymous usage analytics and error reports. It never sends prompts, replies, file contents, file or
folder names, Thread titles, or repository and branch names. Turn either off in Settings › General, or set
`DO_NOT_TRACK=1`. [`telemetry.ts`](packages/host/src/contracts/telemetry.ts) lists every event.

## License

[Elastic License 2.0](LICENSE), © 2026 Verbiflow. Use it, change it and run it for yourself or your company, free.
You may not offer Mako itself as a hosted service. Versions up to v0.1.37 were MIT. Third-party notices are in
[NOTICE](NOTICE).
