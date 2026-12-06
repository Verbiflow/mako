/**
 * Which of an answer's code blocks the person can run in its Thread's terminal, and what Run types there.
 *
 * A block in a shell's language (`bash`, `sh`, `zsh`, `shell`) runs as written, every line of it. A session's block
 * (`console`, `shellsession`, or one with no language) shows commands after a `$ ` prompt among their output: its
 * commands run, without their prompts, and the output is left out; a line the shell would still be reading (a
 * heredoc's body, the next line of a command ending in `\`, `|` or `&&`, or one inside an open quote) goes with its
 * command. A shell block written as a session (`$ npm test` lines) is read as one too.
 *
 * What the block draws must be what the shell receives: a block with a control character other than a tab, or an
 * invisible format character (a bidi override, a zero-width space) that would make the drawn command differ from the
 * typed one, gets no Run. Neither does one that would leave the shell waiting for more: a last line ending in `\`, or
 * a heredoc that never ends.
 */

const SHELLS = new Set(["bash", "sh", "zsh", "shell"])
const SESSIONS = new Set(["console", "shellsession", "shell-session"])

/** The longest block Run types: a script, not a file pasted whole. */
export const MAX_RUN_CHARACTERS = 16_000

const PROMPT = /^\s*\$ /
/** A character the drawn block can't show as the shell reads it. */
const HIDDEN = /[^\P{Cc}\t\n]|[\p{Cf}\u2028\u2029]/u

/** The command a fenced block's Run types, or undefined when it gets no Run. `language`: the fence's, if it named one. */
export function shellCommand(source: string, language: string | null | undefined): string | undefined {
  const name = language?.toLowerCase() ?? ""
  const shell = SHELLS.has(name)
  if (!shell && !SESSIONS.has(name) && name !== "") return undefined
  const text = source.replaceAll("\r\n", "\n").replace(/\n$/, "")
  if (text.length > MAX_RUN_CHARACTERS || HIDDEN.test(text)) return undefined
  const lines = text.split("\n")
  // Only a shell's block is a script without prompts; a session's or an unnamed one is output until a prompt says not.
  const commands = lines.some((line) => PROMPT.test(line)) ? promptedCommands(lines) : shell ? lines : undefined
  if (!commands) return undefined
  const command = withoutBlankEnds(commands).join("\n")
  if (!command.trim() || command.endsWith("\\")) return undefined
  return command
}

/** A session's commands: each prompted line without its prompt, with the lines the shell reads as part of it. */
function promptedCommands(lines: readonly string[]): string[] | undefined {
  const commands: string[] = []
  let command: string | undefined
  let heredoc: { end: string; tabs: boolean } | undefined
  for (const line of lines) {
    if (heredoc) {
      commands.push(line)
      if ((heredoc.tabs ? line.replace(/^\t+/, "") : line) === heredoc.end) heredoc = undefined
      continue
    }
    const prompt = PROMPT.exec(line)
    const next = prompt ? line.slice(prompt[0].length) : command !== undefined && unfinished(command) ? line.replace(/^> ?/, "") : undefined
    if (next === undefined) {
      command = undefined
      continue
    }
    command = prompt ? next : `${command}\n${next}`
    commands.push(next)
    heredoc = heredocOf(next)
  }
  // A heredoc whose end never came would leave the shell reading lines nobody types.
  return heredoc ? undefined : commands
}

/** Whether the shell would read another line for this command: an open quote, or a line ending in `\`, `|`, `&&`, `||`. */
function unfinished(command: string): boolean {
  return /(?:\\|\||&&)\s*$/.test(command) || openQuote(command)
}

function openQuote(command: string): boolean {
  let quote: string | undefined
  for (let index = 0; index < command.length; index++) {
    const character = command[index]
    if (quote === "'") {
      if (character === "'") quote = undefined
    } else if (character === "\\") index++
    else if (quote === '"') {
      if (character === '"') quote = undefined
    } else if (character === "#" && (index === 0 || /\s/.test(command[index - 1]!))) {
      // A comment runs to the end of its line.
      const end = command.indexOf("\n", index)
      if (end < 0) break
      index = end
    } else if (character === "'" || character === '"') quote = character
  }
  return quote !== undefined
}

/** The heredoc a line opens (`<<EOF`, `<<-'EOF'`), whose body follows it: its last one's, when it opens several. */
function heredocOf(line: string): { end: string; tabs: boolean } | undefined {
  // Not a here-string (`<<<`), nor a shift (`1 << 2`): a heredoc's word starts with a letter.
  const last = [...line.matchAll(/(?<!<)<<(-?)\s*(['"]?)([A-Za-z_][\w.-]*)\2/g)].at(-1)
  return last ? { end: last[3]!, tabs: last[1] === "-" } : undefined
}

function withoutBlankEnds(lines: readonly string[]): readonly string[] {
  let start = 0
  let end = lines.length
  while (start < end && !lines[start]!.trim()) start++
  while (end > start && !lines[end - 1]!.trim()) end--
  return lines.slice(start, end)
}

/**
 * What Run sends a shell at its prompt. One line is typed and entered. Several go as one paste where the shell takes
 * pastes whole (`bracketed`, as zsh and bash 5.1 say they do): the shell reads the block as one input, as if it had been
 * pasted, so a line that reads the terminal never takes the lines after it. Otherwise each line is entered in turn.
 */
export function shellInput(command: string, bracketed: boolean): string {
  if (!command.includes("\n")) return `${command}\r`
  return bracketed ? `\x1b[200~${command}\x1b[201~\r` : `${command.replaceAll("\n", "\r")}\r`
}
