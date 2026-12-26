import { spawn, type ChildProcess } from "node:child_process"

/**
 * Options for each ssh session the scorecard opens. A link that drops without closing ends it within 30 s (no answer to
 * six keepalives, 5 s apart), so a tunnel's device sees its channel close and stops, and a cleanup command can't hang on
 * a computer that's gone. Each session its own connection, whatever the person's ssh config says: a shared master
 * (ControlPersist) would hold a command's output open past its end, so it would end only at its deadline. Options given
 * here win over the config, but ssh doesn't pass them to a ProxyJump hop, whose own connection follows the config.
 */
export const SSH_OPTIONS = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "-o", "ServerAliveInterval=5", "-o", "ServerAliveCountMax=6", "-o", "ControlMaster=no", "-o", "ControlPath=none"]

/** The arguments of a tunnel's ssh to `host` carrying `forwards`: one whose forward fails ends, rather than going on without it. */
export const tunnelArgs = (forwards: string[], host: string) => [...SSH_OPTIONS, "-o", "ExitOnForwardFailure=yes", ...forwards, host]

/**
 * A command the scorecard (`scripts/scorecard-sync.ts`) runs on another computer through `program` (ssh), `what` it
 * does, given `input` on its stdin: what it says on stdout, decoded as one UTF-8 stream so a character split between two
 * chunks comes through whole. Its stderr only explains a failure. One that hasn't ended in `withinMs` is ended with its
 * process group and said to have taken too long: a link that drops is ended by ssh's keepalives, but a command that hangs
 * there would hold the run, or its cleanup, forever. In a group of its own, so a second Ctrl-C at the terminal doesn't
 * end a cleanup's commands. A program that can't be started at all fails at once, and nothing is ever signalled for it.
 */
export function boundedCommand(program: string, args: string[], { what, input, withinMs }: { what: string; input: string; withinMs: number }): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { stdio: ["pipe", "pipe", "pipe"], detached: true })
    let text = ""
    let said = ""
    const late = setTimeout(() => {
      reject(new Error(`${what} didn't answer in ${withinMs / 1000} s`))
      // Only a process that was started has a group to end: signalling group 0 would end this process's own.
      if (child.pid === undefined) return
      try {
        process.kill(-child.pid, "SIGKILL")
      } catch {
        // Ended already.
      }
    }, withinMs)
    child.once("error", (error) => {
      clearTimeout(late)
      reject(new Error(`${what}: ${error.message}`))
    })
    child.stdin.on("error", () => undefined)
    child.stdin.end(input)
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => void (text += chunk))
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => void (said += chunk))
    // Once its output has all been read, not only once it has exited.
    child.once("close", (code) => {
      clearTimeout(late)
      if (code === 0) resolve(text.replace(/^\uFEFF/, ""))
      else reject(new Error(`${what}: ${code} ${text}${said}`))
    })
  })
}

/**
 * A port asked for on the remote computer was taken there, or its ssh server refused to listen on it (ssh says the same
 * for both), or the same port was taken on this computer (`here`): another can be drawn.
 */
export class PortTaken extends Error {
  /** Taken on this computer, not the remote one: nothing the remote's ssh server did. */
  readonly here: boolean

  constructor(message: string, here = false) {
    super(message)
    this.here = here
  }
}

/** A tunnel's ssh session: `up` once its command there has said so, and `ended` with how it ended. */
export type Tunnel = { child: ChildProcess; up: Promise<void>; ended: Promise<string> }

/**
 * Port forwards to another computer through `program` (ssh), given its `args` (options, forwards, host), that end with
 * this process however it ends, SIGKILL too. The session runs a command there that reads its input until it closes, and
 * ssh's input is a pipe only this process holds: when this process goes, the pipe closes, ssh passes that on, the
 * command ends and the session with it, and with it its forwards and the listeners they hold there. Never `-N`, whose
 * session runs no command: nothing tells it this process has gone, so it, and its listeners, would stay for good. The
 * command names run `run`, so a sweep there sees the run is alive, and says `up` once the forwards are set up, which
 * `up` waits for (a forward that failed ends ssh first, with ExitOnForwardFailure, and `up` then fails with
 * `PortTaken` when its port there was taken). `ended` says how it ended, with what ssh last said. In a group of its own,
 * so a Ctrl-C at the terminal doesn't cut a remote device off while it's being stopped. The command is cmd.exe's, the
 * shell Windows' OpenSSH runs by default, whose `more` reads its input to its end: another shell (PowerShell, pwsh) fails
 * it before it's up, which the scorecard checks for first (`shellProblem`).
 */
export function openTunnel(program: string, args: string[], { run, what, upWithinMs = 30_000 }: { run: string; what: string; upWithinMs?: number }): Tunnel {
  const child = spawn(program, [...args, `echo up& more > nul & rem MakoScorecard-${run}`], { stdio: ["pipe", "pipe", "pipe"], detached: true })
  let said = ""
  let taken: string | undefined
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => void (said = (said + chunk).slice(-2_000)))
  const ended = new Promise<string>((resolve) => {
    child.once("error", (error) => resolve(`${what} couldn't start: ${error.message}`))
    child.once("close", (code, signal) => {
      const last = said.trim().split(/\r?\n/).at(-1) ?? ""
      taken = /remote port forwarding failed for listen port (\d+)/i.exec(said)?.[1]
      resolve(`${what} ended (${code ?? signal})${taken ? `: port ${taken} on the remote computer is taken, or its ssh server refuses to listen there` : last ? `: ${last}` : ""}`)
    })
  })
  const up = new Promise<void>((resolve, reject) => {
    let heard = ""
    const late = setTimeout(() => {
      reject(new Error(`${what} wasn't up in ${upWithinMs / 1000} s`))
      child.kill()
    }, upWithinMs)
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      if (!(heard += chunk).includes("up")) return
      clearTimeout(late)
      resolve()
    })
    void ended.then((how) => {
      clearTimeout(late)
      reject(taken ? new PortTaken(`${how}, before it was up`) : new Error(`${how}, before it was up`))
    })
  })
  up.catch(() => undefined)
  return { child, up, ended }
}
