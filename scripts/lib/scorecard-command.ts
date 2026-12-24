import { spawn } from "node:child_process"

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
