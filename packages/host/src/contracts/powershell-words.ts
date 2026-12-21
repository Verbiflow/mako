/**
 * The words and operators of a PowerShell line, quotes removed, as `shellWords` gives a Bash one's. Read as Bash, a
 * PowerShell line comes apart: `\` is only a character, a backtick escapes, a quote inside quotes is doubled, `&`
 * before a program runs it, and a here-string (`@'…'@`) holds whole scripts and commit messages, whose own lines
 * would then read as commands. A block's braces end a command, so they come out as `;`. Good enough for the lines
 * agents write, not a full parser.
 */
export function powershellWords(line: string): string[] {
  const words: string[] = []
  let word = ""
  let started = false
  const push = () => {
    if (started) words.push(word)
    word = ""
    started = false
  }
  const add = (text: string) => {
    word += text
    started = true
  }
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]!
    const rest = line.slice(index)
    const here = char === "@" ? /^@(['"])[ \t]*\r?\n/.exec(rest) : undefined
    if (here) {
      const from = here[0].length
      const end = new RegExp(`\\r?\\n${here[1]}@`).exec(rest.slice(from - 1))
      add(end ? rest.slice(from, Math.max(from, from - 1 + end.index)) : rest.slice(from))
      if (!end) break
      index += from - 1 + end.index + end[0].length - 1
      continue
    }
    if (char === "'" || char === '"') {
      const quoted = quotedText(line, index)
      add(quoted.text)
      index = quoted.end
      continue
    }
    if (char === "`" && index + 1 < line.length) {
      const next = line.startsWith("\r\n", index + 1) ? "\r\n" : line[index + 1]!
      index += next.length
      if (!next.endsWith("\n")) add(next)
      continue
    }
    if (rest.startsWith("<#")) {
      const end = rest.indexOf("#>")
      if (end < 0) break
      index += end + 1
      continue
    }
    if (char === "#" && !started) {
      while (index + 1 < line.length && line[index + 1] !== "\n") index += 1
      continue
    }
    if (rest.startsWith("${")) {
      const name = /^\$\{[^}]*\}/.exec(rest)?.[0] ?? rest
      add(name)
      index += name.length - 1
      continue
    }
    if (char === "\n") {
      push()
      words.push("\n")
      continue
    }
    if (/\s/.test(char)) {
      push()
      continue
    }
    const two = rest.slice(0, 2)
    if (two === "&&" || two === "||") {
      push()
      words.push(two)
      index += 1
      continue
    }
    if (char === "&") {
      if (line[index - 1] === ">") {
        add(char)
        continue
      }
      push()
      // At a command's start, or after what its answer is assigned to, `&` runs what follows; after a command it leaves that one behind.
      if (words.length && !STARTS.has(words.at(-1)!) && !words.at(-1)!.endsWith("=")) words.push(char)
      continue
    }
    if (char === ";" || char === "|" || char === "(" || char === ")" || char === "{" || char === "}") {
      push()
      words.push(char === "{" || char === "}" ? ";" : char)
      continue
    }
    add(char)
  }
  push()
  return words
}

/** What a command can follow. */
const STARTS = new Set([";", "&&", "||", "|", "&", "\n", "(", ")"])

/** A quoted string: its text, and where its closing quote is. */
interface Quoted {
  text: string
  end: number
}

/** A quoted string's text from its opening quote, and where it closes: a `$(…)` inside double quotes keeps its own quotes. */
function quotedText(line: string, from: number): Quoted {
  const quote = line[from]!
  let text = ""
  let depth = 0
  for (let index = from + 1; index < line.length; index += 1) {
    const char = line[index]!
    if (quote === '"' && char === "`" && index + 1 < line.length) {
      text += line[++index]!
      continue
    }
    if (quote === '"' && (depth ? char === "(" : line.startsWith("$(", index))) {
      depth += 1
      if (char === "$") text += line[index++]!
    } else if (depth && char === ")") depth -= 1
    else if (depth && (char === "'" || char === '"')) {
      const inner = quotedText(line, index)
      text += line.slice(index, inner.end + 1)
      index = inner.end
      continue
    } else if (!depth && char === quote) {
      if (line[index + 1] !== quote) return { text, end: index }
      index += 1
    }
    text += line[index]!
  }
  return { text, end: line.length }
}

/** What a PowerShell line assigns at its start: `$x = …`, `$env:NAME='1'`, `${env:NAME} = 1`. */
export function powershellAssignment(argv: readonly string[]): { env?: string; value: string[] } | undefined {
  const match = /^\$(?:\{([^}]+)\}|([\w:]+))(?:([+]?=)([\s\S]*))?$/.exec(argv[0] ?? "")
  if (!match) return undefined
  const name = match[1] ?? match[2]!
  let value: string[]
  if (match[3]) value = [...match[4] ? [match[4]] : [], ...argv.slice(1)]
  else {
    const next = /^[+]?=([\s\S]*)$/.exec(argv[1] ?? "")
    if (!next) return undefined
    value = [...next[1] ? [next[1]] : [], ...argv.slice(2)]
  }
  return { value, ...name.toLowerCase().startsWith("env:") && { env: name.slice("env:".length) } }
}

/**
 * What only a PowerShell line holds: a here-string, `$env:`, a variable set (`$x = …`), a block run on from its
 * condition (`){cargo build}`), a bare `C:\…` or `.\…`, whose `\` Bash would drop, or a command of its own
 * (`Get-Content`).
 */
const POWERSHELL_ONLY = [
  /@['"][ \t]*\r?\n/,
  /\$\{?env:/i,
  /(?:^|[;{(\n])\s*\$[\w:]+\s*[+]?=/,
  /\)\s*\{\w/,
  /(?:^|[\s;&|({])(?:[A-Za-z]:|\.{1,2})\\\w/,
  /(?:^|[\s;|({])[A-Z][a-z]+-[A-Z][A-Za-z]+(?=[\s;|)}]|$)/,
]

/** Whether a line is written for PowerShell, where the shell it runs in isn't known. */
export function looksPowershell(line: string): boolean {
  return POWERSHELL_ONLY.some((mark) => mark.test(line))
}
