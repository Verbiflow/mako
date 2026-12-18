# Running Mako on your own Linux machine

A Linux machine you run, such as a server, a spare desktop or a container,
can join your Mako account as a device. Your other devices then see it in the
account's device list, watch and steer its Sessions, and start Threads there,
the same way they reach a Mac. Mako's host runs there with no window and no
browser: it signs in with a code you confirm on a device that is already
signed in.

## From your Mac, over SSH

The quickest way: on a Mac signed in to Mako, open Settings › Devices & sync ›
Devices › Add a machine, keep **Over SSH**, type how you'd ssh there
(`user@host`, `host`, `user@host:port` or a name from `~/.ssh/config`) and
press Set up. Or ask an agent in a Thread on that Mac ("set up my VM at
ada@203.0.113.7 as a machine"): on full access its `machine` tool runs the
same setup; on other access it tells you to press Set up yourself. From a
terminal, `mako-host machine add user@host` does too.

It needs only that the Mac can `ssh` there with a key: no password is typed,
and nothing runs as root but the one package below. Mako then:

1. reads what the machine is (Linux x64 or arm64, glibc 2.28 or later);
2. sends it Node and the Mac's own build of Mako's host, which it installs
   under `~/.mako-host` for that machine's system;
3. installs bubblewrap, which Codex's sandbox runs commands under, with the
   machine's package manager, where you're root there or `sudo` asks no
   password (on Ubuntu 24.04 it also loads AppArmor's profile for it, as
   [Codex asks](#codexs-sandbox)). Otherwise it leaves it for you, and Codex
   says so on its Threads there;
4. joins it to your account with a code: your browser opens the account's
   page, and the machine joins once you approve the code there, signed in.
   Neither Mako nor an agent can approve it for you;
5. runs the host as a systemd user service that starts again when the machine
   restarts (with no user systemd, a process that cron starts at boot),
   through its launcher (`mako-host launch`), which starts it again on a new
   build once no turn runs;
6. installs the agents your Mac has, as Settings › Harnesses does.

A setup that stops says the one thing that fixes it: for a key the machine
refuses, the `ssh-copy-id` line to run on the Mac, else Try again, which goes
on from where it stopped. Running it again on a machine that's set up updates
its host to the Mac's build, without stopping anything running there (see
[How it stays current](#how-it-stays-current)). Remove beside it in Settings › Devices, on the
Mac that set it up, `mako-host machine remove user@host`, or an agent's
`machine` with `remove`, signs the machine out, removes it from the account
and takes Mako off it (its service and `~/.mako-host`); its data in `~/.mako`
stays. A machine that's off when you remove it is out of the account at once,
and Mako stays on it until `mako-host machine remove` reaches it.

Each agent signs in on the machine itself, as below: a machine doesn't take
the account's shared sign-ins, which hand a cloud machine an access token
while Mako Cloud keeps the refresh token, and copying one to a device would
rotate it out from under the other. From the Mac or the browser, a harness
installed here and not signed in offers **Sign in on <machine>**: its own
sign-in runs here, its page opens where you are, and a code it shows is pasted
there and sent here.

## Join with a code

On a machine without Mako yet, install the host from the rolling host-linux
release first, as the user it will run as (not root). It lays the host out in
`~/.mako-host`, checks each download by its sha256, and puts `mako-host` in
`~/.local/bin`:

```sh
curl -fsSL https://github.com/Verbiflow/mako/releases/download/host-linux/install.sh | sh
```

Then join:

```sh
mako-host join --cloud https://api.runmako.co
```

It prints a page and a code:

```
To add this machine to your Mako account, open this page on a device that's signed in:

  https://api.runmako.co/device?code=BCDF-GHJK

and confirm the code BCDF-GHJK there (or go to https://api.runmako.co/device and type it in). It expires in 10 minutes.

Waiting for the code to be confirmed…
```

Settings › Devices › Add a machine, in the app and on the web, shows these
lines with your account's cloud filled in, and says so when the machine joins.

Open the page anywhere you're signed in to Mako, check the code matches, and
approve. The machine is named by its hostname; `--name <name>` names it
otherwise. Once joined, `mako-host` runs as that device, against the same
cloud, with nothing more to set:

```sh
mako-host          # the host, as this device
mako-host status   # the device, its account, and whether its links are connected; takes no lock, so it's safe while the host starts
mako-host leave    # sign out, and remove the device from the account
```

`status` and `leave` ask the running host when there is one, and otherwise act
on the sign-in themselves. `join` needs the host stopped.

## Where the sign-in is kept

The device's credential is sealed in Mako's secret store under a data key. A
Mac keeps that key in its keychain. Linux has no such keychain, so the key is
a file of its own, `~/.mako/secrets/host-key` (or `MAKO_SECRET_KEY_FILE`),
mode 0600, made the first time it's needed. Whoever can read that file can
open the store, as with an SSH host key: keep it on a disk only you can read.
Signing out with `mako-host leave`, or removing the device from any other
device, ends the credential in the cloud at once.

## In a container

The image is the host's Linux image with OpenCode installed (`HARNESSES`
names others, such as `HARNESSES="opencode codex"`, or `none`). It carries
nothing for a harness it isn't given, Claude Code's 356 MB build included;
Settings › Harnesses lists the rest as installable, and installs any of them
later. Build it from a checkout:

```sh
npm ci && npm run build:control-runtime
node scripts/linux-host/prepare.mjs --output /tmp/mako-device-context
docker build -f runtime/host/Dockerfile --target device -t mako-device /tmp/mako-device-context
```

Run it with a volume for its data, which holds its sign-in and its key, so a
new container of the image is the same device. On a machine whose Docker has
AppArmor (Ubuntu, Debian), first load the container's AppArmor profile, once;
it goes into `/etc/apparmor.d`, so it loads again at boot:

```sh
docker run --rm --entrypoint cat mako-device /usr/local/share/mako/device.apparmor | \
  sudo sh -c 'tee /etc/apparmor.d/mako-device | apparmor_parser -r'
```

Then start it:

```sh
docker run --rm --entrypoint cat mako-device /usr/local/share/mako/device-seccomp.json | \
  docker run -d --init --name mako-device -v mako-device:/data \
  --security-opt seccomp=/dev/stdin --security-opt apparmor=mako-device \
  -e MAKO_CLOUD_URL=https://api.runmako.co mako-device --name build-box
docker logs -f mako-device      # shows the page and code to confirm
docker exec mako-device mako-host status
```

On its first start the container joins and then runs the host; after that it
starts as the device it joined as. A code that runs out before it's confirmed
ends the join, and the container stops and keeps its name, so `docker run`
can't run again; `docker start mako-device` starts it with a new code, which
`docker logs` shows. The image builds for x64 and arm64, as Docker's own
system is unless `--platform` says otherwise. On x64 the host runs on Node's
pointer-compressed build; on arm64 Node's own build, since Node's arm64
pointer-compressed one needs glibc 2.38 and the image is Debian 12. A machine
set up over SSH runs the same, and on arm64 with glibc 2.38 or later (Ubuntu
24.04, Debian 13) the pointer-compressed build, which held an idle host in
about a fifth less memory (182 MB against 230, 2026-12-06).

### The container's profiles

The image has bubblewrap, and Codex's sandbox runs each command of its
sandboxed access levels (Ask, Edits, Auto) under it, in user namespaces of
its own, as Chromium's sandbox runs its pages. Docker's default profiles
refuse what they need, so the container runs with two of its own, which the
image carries in `/usr/local/share/mako` (from `runtime/host`). Each is
Docker's default with only that added:

- **seccomp** (`device-seccomp.json`): Docker 29.9's default
  ([moby/profiles](https://github.com/moby/profiles) seccomp v0.2.4) and four
  rules, each with a comment saying why, found by tracing bubblewrap, Codex's
  sandbox and Chromium with `strace`:
  - `clone` making user, mount, PID, network or IPC namespaces (UTS and cgroup
    ones stay refused);
  - `unshare` of a user namespace alone;
  - `mount`, `umount2` and `pivot_root`, which bubblewrap builds its
    sandbox's root with; the kernel lets a container's process make them only
    inside a user namespace it made, so they change nothing outside it.

  `clone3` still answers "not implemented", as in Docker's, so callers use
  `clone`, whose flags the profile can read. `setns`, `keyctl`, `add_key`,
  `bpf`, `io_uring_setup`, `perf_event_open` and the rest stay refused.
  Docker reads the profile when the container is made and keeps it with it,
  so `docker start` needs nothing more.
- **AppArmor** (`device.apparmor`): Docker's `docker-default`, with its
  `deny mount` replaced by the kinds of mount bubblewrap makes (bind mounts,
  read-only remounts, tmpfs, devpts, proc, its root's propagation) and
  `pivot_root`. Under `docker-default` every command Codex sandboxes fails
  ("bwrap: Failed to make / slave: Permission denied"). Chromium needs only
  the seccomp profile, except on Debian 13, whose AppArmor 4.1 has
  `docker-default` refuse making user namespaces at all; this profile
  declares AppArmor's 3.0 policy, as Docker's newer releases do, so they're
  made. Docker ignores the option where it has no AppArmor, as Docker
  Desktop and OrbStack on a Mac haven't.

Measured on 2026-12-06 with Codex 0.174.0 and the image's bubblewrap and
Chromium, as a user who isn't root: Ubuntu on GitHub's runners (Docker 28),
Debian's cloud images under KVM with their own `docker.io` (20.10 and 26.1),
and OrbStack:

| Host | Docker's defaults | the device's profiles | `seccomp=unconfined apparmor=unconfined` |
|---|---|---|---|
| Ubuntu 24.04, x64 and arm64 | Codex's sandbox and Chromium's fail | both work | both fail: Ubuntu gives an unconfined process's user namespace no capabilities (`kernel.apparmor_restrict_unprivileged_userns`), so bubblewrap can't set up its network |
| Ubuntu 22.04, x64 | both fail | both work | both work |
| Debian 12 and 13, x64 | both fail | both work | both work |
| OrbStack on a Mac, arm64 | both fail | both work | both work |

Under the device's profiles a container still can't call `keyctl` or
`io_uring_setup`, make a UTS or cgroup namespace, `unshare` a mount
namespace, or mount anything outside a user namespace of its own (root in it
can't mount the host's proc), all of which `unconfined` allows but the last.
Under Docker's defaults Codex can't sandbox anything: each command it runs
sandboxed fails, so it can only ask to run it outside the sandbox. Full access
runs unsandboxed either way.

## Codex's sandbox

On your own Linux box, Codex sandboxes its commands with bubblewrap, as
[Codex's own page](https://learn.chatgpt.com/docs/sandboxing) says: it runs
the first `bwrap` on `PATH`, and with none it warns on every Thread and falls
back to a copy of its own. Setting a machine up from a Mac installs it where it
can (above). Otherwise install it yourself:

```sh
sudo apt install bubblewrap   # Debian, Ubuntu
sudo dnf install bubblewrap   # Fedora
```

Ubuntu 24.04 keeps unprivileged user namespaces from it until AppArmor's
profile for it is loaded:

```sh
sudo apt install apparmor-profiles
sudo install -m 0644 /usr/share/apparmor/extra-profiles/bwrap-userns-restrict /etc/apparmor.d/bwrap-userns-restrict
sudo apparmor_parser -r /etc/apparmor.d/bwrap-userns-restrict
```

`bwrap --unshare-user --unshare-net --ro-bind / / /bin/true` exits 0 once
Codex's sandbox can run there.

## As a service

`runtime/host/mako-host.service` runs the host as a systemd user service.
Join first, as the same user, then:

```sh
cp runtime/host/mako-host.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now mako-host
loginctl enable-linger "$USER"
```

The unit expects `mako-host` on its `PATH`: `install.sh` puts it in
`~/.local/bin`, and the host then updates itself. From a built checkout,
`ln -s "$PWD/packages/host/dist/mako-host.js" ~/.local/bin/mako-host` runs
that checkout's build, which nothing updates.

Enabling the unit starts it with the user's systemd manager. With lingering
enabled that happens at boot, even before login. On a crash systemd waits
five seconds before restarting it. On stop it signals the launcher, which
passes the signal to the host once so the host can finish cleanup.

Without user systemd, SSH setup starts a background process and uses
`@reboot` where cron is available. This launcher (`launch --recover`) retries
a crash after 1, 2, 4, 8 and 16 seconds, then stops. A run lasting 30 seconds
resets the retry count. A clean quit stays stopped. During a delay,
`mako-host stop` cancels the pending retry. The first requested
restart and an update start immediately. Repeated rapid restart requests
use the same delays, even under a supervisor.

## How it stays current

Mako's host and the harness builds it pins move forward on every Linux machine
with nobody pressing anything, and never in the middle of a turn. Which build
a machine moves to depends on how it was set up, and the machine keeps that in
`~/.mako-host/follows`, so the two never fight:

| Machine | Follows (`follows`) | Gets a new build |
|---|---|---|
| Set up from a Mac over SSH | `mac`: the Mac that set it up | When that Mac sets it up again (Settings › Devices' Update, or the Mac doing so by itself as it updates). It never reads the release. |
| Joined by hand, installed with `install.sh` | `release`: the rolling host-linux release | It looks every four hours or so (each machine a little apart), and when another of your devices asks it to update. |
| The device container | `release` (the image sets `MAKO_HOST_FOLLOWS`) | The same; the new build goes into the `/data` volume. |

**The release.** Each push to Mako's main that changes the host builds it for
x64 and arm64 and replaces the assets of one prerelease, `host-linux`
([its manifest](https://github.com/Verbiflow/mako/releases/download/host-linux/manifest.json)):
the commit it was built from, when, the sha256 of each machine's build, the
Node it runs on, and the harness builds it pins. It's a prerelease, never
`latest`, so the Mac app's updater never reads it.

**Laid out beside, swapped once idle.** A machine downloads the build for its
architecture, checks it against the manifest's sha256 (a mismatch is
discarded, never unpacked), and unpacks it under `~/.mako-host/builds` beside
the one running, with the Node it names. A Mac setting a machine up lays its
own build out the same way. Then the host waits until no turn runs on it, as a
Mac's **Install once agents finish** does: a turn under way, or one queued to
start, finishes first, and new ones go on starting meanwhile. Once none runs,
it fetches the new build's pinned harness builds beside the old ones (Mako's
own copies, never your own installs), points `current` at the new build and
leaves; its launcher starts the new build at once. Nothing is restarted while
a turn runs, and a machine that's off just updates when it's next idle.

**Going back.** The build that ran stays as `previous`. A new build that ends
before it has started, or that the launcher has started twice without it
coming up, is swapped back for the previous one, which runs again. Older
builds go once nothing names them.

**In the container**, the image's own host (`/opt/mako`) is read-only. The
launcher runs whichever is newer, the image's build or the one in the volume:
a newer image takes over from an older download, and a newer download from an
older image.

**Choosing otherwise.** `MAKO_HOST_UPDATES` in the host's environment (an
`Environment=` line in a drop-in for the service, or `-e` for the container):

- `ask`: the host only updates when another of your devices asks it to.
- `off`: it never updates itself; run `install.sh` again, or pull a newer image.

`MAKO_HOST_RELEASE_URL` names another manifest (a test's). `mako-host update`
asks the running host for its update now and says how it stands.
Only an absent host lets setup switch builds immediately. If the check
fails, setup leaves the new build staged. For an older host without an
updater, SSH setup waits for its own stop command to succeed before
switching builds.

A host from a checkout run by hand has no launcher, so it doesn't update itself
and says so.

## When memory runs out

When agents fill a Linux machine's memory, its kernel ends a process to free
some. Mako asks the kernel to end an agent's process first so the host can
keep the machine's other Threads running.

- Every process the host starts asks to be ended first (`oom_score_adj` 800):
  each harness, the tools and builds it runs, a Thread's apps and checks, and
  the shells in its terminals.
- The service asks for the host to be ended last (`OOMScoreAdjust=-900`), and
  keeps the host running when one of its processes is ended
  (`OOMPolicy=continue`); systemd's default stops the whole service then. A
  user's own systemd lowers the host only as far as its own score, usually
  100, which is still far below every agent's. `machine add` writes the same
  service.
- The Thread whose agent was ended says so: "This machine ran out of memory,
  and Linux stopped Claude Code". What the agent did so far stands, and
  Continue turn picks it up. Mako doesn't continue it by itself, since the
  same work would likely fill the memory again.

A service manager can also give builds and harnesses a separate memory budget.
Set `MAKO_CHILD_CGROUP` to the absolute path of a cgroup v2 directory under
`/sys/fs/cgroup/` with its own `memory.max`. The host needs write access to
`cgroup.procs` there and at the common ancestor of that group and the host's
group. The host moves each child just after spawn and checks the child group's
kill counter. Later descendants inherit that group. A child that forks before
the move can leave that early descendant in the host's group. Without a
delegated group the host still sets kill scores as above.

The machine's administrator can protect the host further, once, for the user
it runs as: its user's systemd may then give the host -900, and memory the
kernel takes back from other users and services first (`MemoryLow`). As that
user:

```sh
U=$(id -u)
for unit in "user@$U.service" "user-$U.slice" user.slice; do sudo mkdir -p "/etc/systemd/system/$unit.d"; done
printf '[Service]\nOOMScoreAdjust=-900\nMemoryLow=1G\n' | sudo tee "/etc/systemd/system/user@$U.service.d/50-mako.conf"
printf '[Slice]\nMemoryLow=1G\n' | sudo tee "/etc/systemd/system/user-$U.slice.d/50-mako.conf" /etc/systemd/system/user.slice.d/50-mako.conf
# The user's other services keep the score they had (200), rather than the one the line above gives its systemd.
mkdir -p ~/.config/systemd/user.conf.d
printf '[Manager]\nDefaultOOMScoreAdjust=200\n' >~/.config/systemd/user.conf.d/50-mako.conf
sudo systemctl daemon-reload
```

It takes effect when the user's systemd starts again: after a restart of the
machine, or `sudo systemctl restart "user@$U.service"`, which ends that
user's sessions. `cat /proc/$(systemctl --user show -p MainPID --value mako-host)/oom_score_adj`
then reads -900.

## Harnesses

Each harness signs in on the machine as it does on a Mac: through the
harness's own login, or a key in the environment it reads (such as
`ANTHROPIC_API_KEY` for OpenCode's Anthropic models). In a container, pass
keys with `-e` or an env file.

## Reaching it directly

Your other devices reach the machine through Mako's cloud. When they're on
its network, or on your tailnet, they also reach it directly: it listens on
its private network addresses with its own certificate, and with Tailscale
running and HTTPS certificates on, it serves itself on your tailnet at
port 47443. Nothing is open without a token Mako's cloud signed for your
account. In a container on Docker's default bridge network, the address it
listens on isn't one your other devices can reach, so they stay on the cloud
path unless it runs with `--network host` or has Tailscale inside. `MAKO_DIRECT_ROUTES=0` turns this off. See
[direct-routes.md](direct-routes.md).
