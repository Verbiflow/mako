<p align="center">
  <img src="mako-icons/dark/logomark-1024.png" width="72" alt="" />
</p>

<h1 align="center">Mako</h1>

<p align="center">
  One desk for your coding agents.<br />
  Claude Code, Codex, Cursor, Grok, Devin, OpenCode and Antigravity, side by side.
</p>

<p align="center">
  <a href="https://github.com/Verbiflow/mako/releases"><img src="https://img.shields.io/github/v/release/Verbiflow/mako?display_name=tag&sort=semver&color=black" alt="Latest release" /></a>
  <img src="https://img.shields.io/badge/macOS-Apple%20silicon-black" alt="macOS on Apple silicon" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Elastic%202.0-black" alt="Elastic License 2.0" /></a>
</p>

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/images/desk-light.png" />
  <img src="docs/images/desk-dark.png" alt="Mako: the rail of Threads on the left, an Apex and its twelve Fins in the middle, its overview on the right" />
</picture>

## Every agent, one desk

Each conversation is a Thread. Pick the agent, model, effort and account per Thread, and switch mid-conversation.
Mako runs the agent CLIs you already have, signed in with your own accounts. It also lists the sessions you started
in a terminal, so you can pick them up here.

<p align="center"><img src="docs/images/agents.png" width="560" alt="The model picker listing every installed harness and its models" /></p>

## Agents that run agents

Make a Thread an Apex and give it an area of work. It starts Fins, each a Thread of its own, on whichever agents suit
the job, follows their work, and brings you only what needs you: a command to approve, a question to answer.

<p align="center"><img src="docs/images/fins.gif" width="720" alt="Approving a Fin's command and answering another Fin's question from the Apex" /></p>

## Run it anywhere

Move a Thread to the cloud, another Mac or your own Linux machine in the middle of the work, and bring it back. The
worktree and every agent's session go with it. Sign in and the same Threads are on your phone.

<p align="center">
  <img src="docs/images/move.gif" height="420" alt="Moving a Thread from this Mac to the cloud" />
  &nbsp;
  <img src="docs/images/phone.png" height="420" alt="The same Threads on a phone" />
</p>

## Your look

Pick a look, in light or dark. Ask an agent and it makes you a new one.

<p align="center"><img src="docs/images/looks.gif" width="720" alt="Cycling through Mako's looks" /></p>

## Also

- Changes, diffs, commits and pull requests beside the conversation.
- Rewind to any prompt, files included.
- Agents can use your browser and your Mac's apps.
- Automations: saved prompts that run as Threads on a schedule, on a commit or by hand.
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
- [Browser and computer control](docs/browser-and-computer-control.md)
- [Architecture](docs/architecture.md) · [Development](docs/development.md) · [Contributing](CONTRIBUTING.md)

## Privacy

Mako sends anonymous usage analytics and error reports. It never sends prompts, replies, file contents, file or
folder names, Thread titles, or repository and branch names. Turn either off in Settings › General, or set
`DO_NOT_TRACK=1`. [`telemetry.ts`](packages/host/src/contracts/telemetry.ts) lists every event.

## License

[Elastic License 2.0](LICENSE), © 2026 Verbiflow. Use it, change it and run it for yourself or your company, free.
You may not offer Mako itself as a hosted service. Versions up to v0.1.37 were MIT. Third-party notices are in
[NOTICE](NOTICE).
