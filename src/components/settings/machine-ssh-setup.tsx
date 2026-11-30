import { localWords } from "@mako/protocol/computer-words"
import { useState, type FormEvent } from "react"
import { ArrowUpRightIcon, CheckIcon } from "lucide-react"
import {
  MACHINE_SETUP_STEPS,
  type MachineSetup,
  type MachineSetupInput,
  type MachineSetupStep,
} from "@mako/host/contracts/machine-setups"
import { Action } from "@/components/ui/kit"
import { Shimmer } from "@/components/ui/shimmer"
import { Spinner } from "@/components/ui/spinner"
import { cn } from "@/lib/utils"

/** Add a machine over SSH, as a Mac's window offers it: what Settings needs of the setups this Mac's host runs. */
export interface SshSetupProps {
  setups: readonly MachineSetup[]
  /** Why a start couldn't be taken at all; a setup that stopped says so in its own state. */
  refused: string | undefined
  start(input: MachineSetupInput): Promise<MachineSetup | undefined>
  stop(id: string): void
}

const ORDER: readonly MachineSetupStep[] = [
  "reach",
  "send",
  "install",
  "approve",
  "start",
  "agents",
]

/**
 * One field and Set up: this Mac reaches the machine with the person's own SSH key, installs Mako's host there, and
 * the machine joins once they approve its code on their account's page, which opens by itself. Every stop says the one
 * thing that fixes it: a line to run here (adding this Mac's key there), or Try again, which goes on where it stopped.
 */
export function SshSetup({
  setups,
  refused,
  start,
  stop,
  openUrl,
  copy,
  onDone,
}: SshSetupProps & {
  openUrl(url: string): void
  copy(line: string): void
  onDone(): void
}) {
  const [ssh, setSsh] = useState("")
  const [id, setId] = useState<string>()
  const [starting, setStarting] = useState(false)
  // The setup this field started, while the field still names its machine: a new name is a new setup.
  const ours = id ? setups.find((each) => each.id === id) : undefined
  const setup = ours?.ssh === ssh.trim() ? ours : undefined
  const go = async (event?: FormEvent) => {
    event?.preventDefault()
    if (!ssh.trim() || starting) return
    setStarting(true)
    const started = await start({ ssh: ssh.trim() })
    setStarting(false)
    if (started) setId(started.id)
  }
  const state = setup?.state
  const working =
    state !== undefined && state.step !== "failed" && state.step !== "ready"
  return (
    <div data-machine-ssh className="flex flex-col gap-4">
      <form
        onSubmit={(event) => void go(event)}
        className="flex items-center gap-2"
      >
        <input
          data-machine-ssh-target
          aria-label={localWords("How this Mac reaches it over SSH")}
          autoFocus
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          placeholder="user@host"
          value={ssh}
          disabled={working}
          onChange={(event) => setSsh(event.target.value)}
          className="h-8 min-w-0 flex-1 bg-raised px-3 font-mono text-ui text-foreground outline-none placeholder:text-faint focus-visible:bg-fill-selected disabled:text-muted-foreground"
        />
        {working && setup ? (
          <Action tone="ghost" onClick={() => stop(setup.id)}>
            Stop
          </Action>
        ) : (
          <Action tone="solid" type="submit" disabled={!ssh.trim() || starting}>
            {starting ? <Spinner /> : null}
            {state?.step === "failed" ? "Try again" : "Set up"}
          </Action>
        )}
      </form>
      {refused && !setup ? (
        <p className="text-label leading-relaxed text-pretty text-negative">
          {refused}
        </p>
      ) : null}
      {setup && state ? (
        state.step === "ready" ? (
          <div
            data-machine-ssh-ready
            className="animate-enter flex items-start gap-3"
          >
            <span className="flex size-6 shrink-0 items-center justify-center bg-positive/12 text-positive">
              <CheckIcon className="size-3.5" strokeWidth={2.5} />
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <p className="text-ui font-medium">
                {state.already
                  ? `${state.device.name} is up to date`
                  : `${state.device.name} joined your account`}
              </p>
              <p className="text-label leading-relaxed text-pretty text-faint">
                Its host runs as{" "}
                {state.service === "systemd" ? "a service" : "a process"}
                {state.linger
                  ? " and starts again when the machine restarts"
                  : " until the machine restarts"}
                .
                {state.agents.length
                  ? ` ${state.agents.map((each) => `${each.harness} ${each.outcome === "failed" ? "didn't install" : "is installed"}`).join(", ")}.`
                  : ""}
              </p>
            </div>
            <Action tone="solid" onClick={onDone}>
              Done
            </Action>
          </div>
        ) : (
          <ol data-machine-ssh-steps className="flex flex-col gap-2 text-ui">
            {MACHINE_SETUP_STEPS.map(({ step, words }) => {
              const at =
                state.step === "failed"
                  ? state.at
                  : state.step === "agents"
                    ? "start"
                    : state.step
              const place =
                ORDER.indexOf(step) -
                ORDER.indexOf(at === "agents" ? "start" : at)
              const done =
                place < 0 || (state.step === "agents" && step === "start")
              const current = place === 0 && !done
              return (
                <li
                  key={step}
                  data-machine-ssh-step={step}
                  data-state={
                    done
                      ? "done"
                      : current
                        ? state.step === "failed"
                          ? "stopped"
                          : "working"
                        : "later"
                  }
                  className="flex flex-col gap-1.5"
                >
                  <div className="flex items-center gap-2.5">
                    <span
                      aria-hidden
                      className={cn(
                        "flex size-4 shrink-0 items-center justify-center",
                        done ? "text-positive" : "text-faint"
                      )}
                    >
                      {done ? (
                        <CheckIcon className="size-3.5" strokeWidth={2.5} />
                      ) : current &&
                        state.step !== "failed" &&
                        state.step !== "approve" ? (
                        <Spinner />
                      ) : (
                        <span className="size-1.5 bg-current" />
                      )}
                    </span>
                    <span
                      className={cn(
                        done
                          ? "text-muted-foreground"
                          : current
                            ? "text-foreground"
                            : "text-faint"
                      )}
                    >
                      {current &&
                      state.step !== "failed" &&
                      state.step !== "approve" ? (
                        <Shimmer text={words} />
                      ) : (
                        words
                      )}
                    </span>
                  </div>
                  {current && state.step === "approve" ? (
                    <div
                      data-machine-ssh-approve
                      className="ml-6.5 flex flex-col gap-2"
                    >
                      <p className="text-label leading-relaxed text-pretty text-faint">
                        Your browser opened your account's page. Approve the
                        machine there if it shows this code; it joins once you
                        do.
                      </p>
                      <div className="flex items-center gap-3">
                        <code className="bg-raised px-3 py-1.5 font-mono text-title tracking-wider text-foreground">
                          {state.code}
                        </code>
                        <Action
                          tone="ghost"
                          onClick={() => openUrl(state.page)}
                        >
                          Open the page
                          <ArrowUpRightIcon />
                        </Action>
                      </div>
                    </div>
                  ) : null}
                  {current && state.step === "failed" ? (
                    <div
                      data-machine-ssh-failed={state.problem}
                      className="ml-6.5 flex flex-col gap-2"
                    >
                      <p
                        role="alert"
                        className="text-label leading-relaxed text-pretty text-negative"
                      >
                        {state.message}
                      </p>
                      {state.fix.kind === "run" ? (
                        <div className="flex flex-col gap-1.5">
                          <p className="text-label leading-relaxed text-pretty text-faint">
                            {state.fix.why} Run it in Terminal, then Try again.
                          </p>
                          <div className="flex items-center gap-1 bg-raised">
                            <pre className="min-w-0 flex-1 px-3 py-2 font-mono text-label wrap-anywhere whitespace-pre-wrap text-foreground">
                              {state.fix.line}
                            </pre>
                            <Action
                              tone="ghost"
                              size="xs"
                              className="m-0.5"
                              onClick={() =>
                                copy(
                                  state.fix.kind === "run" ? state.fix.line : ""
                                )
                              }
                            >
                              Copy
                            </Action>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </li>
              )
            })}
          </ol>
        )
      ) : (
        <p className="text-label leading-relaxed text-pretty text-faint">
          {localWords("How you'd ssh there from this Mac, with your key. Mako installs its host there as that user, with the agents this Mac has, and the machine joins once you approve its code.")}
        </p>
      )}
    </div>
  )
}
