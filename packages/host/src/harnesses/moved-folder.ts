import { z } from "zod"
import { drivePath } from "@mako/protocol/local-folder"
import { kept, windowsStyle } from "../base/path-style.js"

/*
 * What a harness kept of a session names the folder it ran in, and the model reads it again when the session goes on
 * in another folder. This rewrites that text: every whole path under the first folder becomes the same path under the
 * second, whichever system wrote it. A session recorded on Windows goes on under `/` and back, so the whole path
 * changes style, not only its start: `C:\Users\ana\app\src\a.ts` is `/work/app/src/a.ts`, never `/work/app\src\a.ts`.
 *
 * One Windows folder is written many ways in one session: with `\` or `/` or both, its drive in either case, as Git
 * Bash writes it (`/c/Users/…`), with the long-path prefix (`\\?\`), in a `file://` link, and with every `\` doubled
 * in printed JSON. All of them are that folder.
 *
 * Only the path changes. What follows it in the text (`&& ls src/lib`, `s/a/b/`, a date, `\d+`) stays as it was said,
 * so where a path's end can't be told, the rewrite stops early rather than late.
 */

/**
 * Before a path from `/`: the start, whitespace (or the `\n`, `\r`, `\t` of printed JSON), a quote, `=`, `:`, `(`, `<`,
 * a backtick, or `file://`. A path inside a longer one (`/Volumes/b/Users/k/main` holding `/Users/k/main`) is never taken.
 */
const BEFORE = String.raw`(?<=^|[\s"'=:(<\x60]|\\[nrt]|file://)`
/** Before a drive or a share: anything but a letter or a digit, since no longer path can hold one. */
const BEFORE_DRIVE = String.raw`(?:(?<![A-Za-z0-9_\\])|(?<=\\[nrt]))`
/** Letters of the scripts that put spaces between words; in one that doesn't, the next word touches the path. */
const LETTER = String.raw`\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{M}`
/** What makes a longer name of the folder's own: `app+x`, `app(1)`, and the copies Explorer and Finder name (`app - Copy`, `app (2)`, `app copy`). */
const SIBLING = String.raw`[+@~]\w|\(\d+\)| - Copy\b| (?:\(\d+\)|\d+|copy(?: \d+)?)[\\/]`
/** After a path: its end, or what no folder name continues with (`main` is not `main2` or `main.old`). */
const AFTER = String.raw`(?=$|[^\w.%${LETTER}-])(?!${SIBLING})`
/** Between two names of a Windows path, as text has it. */
const SEPARATOR = String.raw`(?:\\+|/)`
const Said = z.string()
/** What ends a path nothing encloses, besides an unopened bracket: a space, what Windows allows in no name (but `*` and `?`, a glob's), a link's query, and what joins it to the next thing said. */
const PATH_END = /[\s:"<>|`,;，。、；：→\p{Cc}]|&&|\?[\w.[\]-]*[=&]|(?<!\p{L})'|'(?!\p{L})/uy
/** What no single path holds: so what's in these quotes is a command or a sentence that starts with one, or a link with a query. */
const NOT_ONE_PATH = /[:"<>|`\p{Cc}]|\s[\\/*$'?]|[\\/]\s|\s--?\w|&&|;\s|\?[\w.[\]-]*[=&]|\sand\/or\s|[\\/]bin[\\/][^\\/\s]+\s|\.[a-z][a-z0-9]{0,5}[,;]?\s.*[\\/]/u
/** Before a quote that holds a command: `bash -lc`, `cmd /c`, `pwsh -Command`. */
const COMMAND = /\s[-/]\w*c(?:ommand)?\s+$/i
/** The end of a file's name. A capital isn't one: `Acme.Web` is a folder. */
const FILE = /[^.\\/]\.[a-z][a-z0-9]{0,5}$/
/** A `\` that spells a character (`\n`, `\u001b`), not one before a name on the way to another (`\tests\a.ts`). */
const SPELLED = /\\(?:u[\da-fA-F]{4}|x[\da-fA-F]{2}|0|[nrt](?![^\\/\s:"'`<>|]*\\[^\\nrt\s"'`]))/y
/**
 * A `\` before a file in the folder a tool was given as `C:/…` (`\tsconfig.json:3`), or `node_modules`, whose letter
 * spells a character too. JSON printed there says `\nREADME.md` or goes on with another `\`, which this leaves alone,
 * and what a string of it holds (`Found.printed`) isn't read this way at all.
 */
const NAMED = /\\[nrt](?:(?![A-Z])[^\\/\s:"'`<>|,;()]*\.[a-z][a-z0-9]{0,5}(?![\w\\/.-])|(?<=n)ode_modules(?![\w.-]))/y
/** How far past a folder its closing quote is looked for: longer than any path. */
const LONGEST = 1024

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** `text` as a pattern that takes either case of each letter, as Windows compares names. */
function eitherCase(text: string): string {
  return Array.from(text, (letter) => {
    const forms = [...new Set([letter, letter.toLowerCase(), letter.toUpperCase()])].filter((form) => form.length === letter.length)
    return forms.length > 1 ? `[${forms.join("")}]` : escaped(letter)
  }).join("")
}

/** `text` as `spell` writes it, or as a `file://` link does. */
function orEncoded(text: string, spell: (text: string) => string): string {
  const forms = [...new Set([text, encodeURI(text)])].map(spell)
  return forms.length > 1 ? `(?:${forms.join("|")})` : forms[0]!
}

/** A folder in the one spelling it's kept in, without a separator at its end, and the style it's written in. */
type Folder = { path: string; windows: boolean }

function folderOf(path: string): Folder {
  const plain = kept(drivePath(path))
  const windows = windowsStyle(plain)
  return { path: plain.replace(windows ? /\\+$/ : /\/+$/, ""), windows }
}

/** Each pattern `folder` is found by. A macOS process may write a temporary folder with or without `/private`. */
function patternsOf({ path: folder, windows }: Folder): string[] {
  if (!windows) {
    const bare = folder.replace(/^\/private(?=\/(?:var|tmp|etc)\/)/, "")
    return (bare === folder ? [folder, `/private${folder}`] : [folder, bare]).map((path) => BEFORE + orEncoded(path, escaped) + AFTER)
  }
  const [root = "", ...rest] = folder.replace(/^\\\\/, "").split("\\").filter(Boolean)
  const names = rest.map((name) => SEPARATOR + orEncoded(name, eitherCase)).join("")
  if (!root.endsWith(":")) return [String.raw`${BEFORE_DRIVE}(?:\\{2,}|//)${eitherCase(root)}${names}${AFTER}`]
  const drive = eitherCase(root.slice(0, 1))
  // A whole drive is only ever a folder when a separator follows it: `C:` alone is the drive's own name.
  const after = names ? AFTER : String.raw`(?=[\\/])`
  return [
    String.raw`${BEFORE_DRIVE}(?:(?:\\+|//)\?${SEPARATOR}|/)?${drive}(?::|%3[Aa])${names}${after}`,
    `${BEFORE}/${drive}${names}${after}`,
  ]
}

/** Where a folder was found in a text, and how that text writes paths. */
interface Found {
  text: string
  /** Where the folder starts and ends there. */
  start: number
  end: number
  /** How many `\` the text puts between two names: none when it wrote the folder with `/`; undefined when `\` is no separator. */
  run: number | undefined
  /** Whether the text says nothing but this path. */
  alone: boolean
  /** Whether a string of a printed object (`{"stdout":"C:/app\npackage.json"}`) seems to hold it: there `\n` is a line's end. */
  printed: boolean
}

const at = (pattern: RegExp, text: string, index: number) => {
  pattern.lastIndex = index
  return pattern.test(text)
}

/**
 * Where what encloses the path ends, when all of it is one path: its names may then hold spaces. Backticks don't say
 * so: what they hold is mostly a command, whose arguments are its own.
 */
function enclosed({ text, start, end, alone }: Found): number | undefined {
  const near = text.slice(end, end + LONGEST)
  const quote = /\\*["']$/.exec(text.slice(Math.max(0, start - 16), start))?.[0]
  if (quote && COMMAND.test(text.slice(Math.max(0, start - quote.length - 24), start - quote.length))) return undefined
  const length = quote ? near.indexOf(quote) : alone && start === 0 && end + near.length === text.length ? near.length : -1
  return length < 0 || NOT_ONE_PATH.test(near.slice(0, length)) ? undefined : end + length
}

/** The length of the separator at `index`, below a folder found at `start`; 0 when there is none. `name` is what the text says before it. */
function separatorAt({ text, start, run, printed }: Found, index: number, name: string): number {
  if (text.charAt(index) === "/") return 1
  if (run === undefined) return 0
  let length = 0
  while (text.charAt(index + length) === "\\") length++
  if (length !== (run || 1)) return 0
  const next = text.charAt(index + length)
  // `"C:\app\"` ends in a separator; in `\"C:\app\"` and `"cat C:/app\"` the `\` is the quote's.
  if (/["'`]/.test(next)) return run && text.charAt(start - 1) === next && text.charAt(start - 2) !== "\\" ? length : 0
  const spelled = at(SPELLED, text, index)
  // A text that writes `/` has `\` between names only where a tool went on from the folder it was given (`C:/app/src\a.ts`).
  if (!run) return (spelled && (printed || !at(NAMED, text, index))) || /\s/.test(next) || FILE.test(name) ? 0 : length
  return spelled && FILE.test(name) ? 0 : length
}

/** What follows a folder in a text, rewritten, and where it ended there. */
type Below = { text: string; end: number }

/** The rest of a path below its folder, each separator as `separator` writes it. */
function below(found: Found, separator: string): Below {
  const { text } = found
  const close = enclosed(found)
  let written = ""
  let index = found.end
  let name = index
  let open = 0
  for (; index < (close ?? text.length); index++) {
    const length = separatorAt(found, index, text.slice(name, index))
    if (length) {
      written += text.slice(name, index) + separator
      name = index + length
      index = name - 1
      continue
    }
    const letter = text.charAt(index)
    // A folder with no separator after it has nothing below it.
    if (letter === "\\" || index === found.end) break
    if (close !== undefined) continue
    if (/[([{]/.test(letter)) open++
    else if (/[)\]}]/.test(letter) && !open--) break
    else if (!(open && letter === ",") && at(PATH_END, text, index)) break
  }
  return { text: written, end: name }
}

/**
 * Before a quote that opens a string of JSON, or of an object as Python and Node print it: `{`, `[`, `,`, or a key's `:`.
 * What an error says before a path isn't a key (`Error: "C:/app\tsconfig.json"`, `does not exist: '…'`).
 */
const OPENS_STRING = /(?:[,[{]|(?<!\w \w{1,60}|^\w{0,60}error):)\s*(?![^])/im

/** Before a quote that opens a string of a shell line or a sentence: a space, `=`, `(`, `+`, or an option (`-d','`). After a letter it's an apostrophe. */
const OPENS_WORDS = /(?:^|[\s=(+]|\s-\w+)$/

/**
 * After a quote that closes: a space, a mark, another quote or the end. So the second `'` of `tr '[' ']'` closes its
 * words, and the first `"` of `["C:/app"]` opens a string even where a stray `"` came before it.
 */
const ENDS = /$|[\s,;:.)\]}|&+"']/y

/** What Node prints in backticks, up to the one that closes it: only a string that holds both other quotes. */
const BACKTICKED = /`(?=[^`\n]*')(?=[^`\n]*")[^`\n]*`/y

/**
 * Whether a printed string (`OPENS_STRING`) holds each place asked about, in order. A printed string ends at its own
 * quote and nowhere else: the other kinds in it (`don't`, `['a', 'b']`) are what it says. Quoted words end at theirs too,
 * so the `'` that closes `','` opens nothing, but a printed string may start in them (`say '{"stdout":"…"}'`), and they
 * go on after it.
 */
function printedStrings(text: string): (index: number) => boolean {
  const marks = /\\.|["'`\n]/g
  let mark = marks.exec(text)
  /** The quote of the printed string it's in, and those of the words around it, the outer first (`bash -c "cut -d',' a"`). */
  let string: string | undefined
  let words: string[] = []
  const left = (quote: string) => (words = words.slice(0, words.indexOf(quote)))
  return (index) => {
    for (; mark && mark.index < index; mark = marks.exec(text)) {
      const [said] = mark
      if (said === "\n") {
        string = undefined
        words = []
      } else if (said === string) {
        // A string of the words' own quote can't be in them: theirs was a stray one.
        if (words.includes(said)) left(said)
        string = undefined
      } else if (string || said.length > 1) continue
      else {
        const before = text.slice(Math.max(0, mark.index - 80), mark.index)
        const within = words.includes(said)
        const opens = said === "`" ? at(BACKTICKED, text, mark.index) : !within || !at(ENDS, text, mark.index + 1)
        if (opens && OPENS_STRING.test(before)) string = said
        else if (within) left(said)
        else if (said !== "`" && OPENS_WORDS.test(before)) words.push(said)
      }
    }
    return string !== undefined
  }
}

/** Text rewritten; `alone` when it's the value of something that names one path (a call's `target_file`). */
export type Move = (text: string, alone?: boolean) => string

/**
 * Rewrites text that names paths under `from` so it names them under `to`; undefined when both are one folder. A path
 * already under `to` stays, and of two folders one inside the other the longer is taken, so a rerun changes nothing
 * and a move back lands where it began.
 */
export function movedFolder(from: string, to: string): Move | undefined {
  const source = folderOf(from)
  const target = folderOf(to)
  if (!source.path || !target.path || source.path === target.path) return undefined
  const choices = [
    ...patternsOf(target).map((pattern) => ({ pattern, keep: true, size: target.path.length })),
    ...patternsOf(source).map((pattern) => ({ pattern, keep: false, size: source.path.length })),
  ].sort((left, right) => right.size - left.size)
  const pattern = new RegExp(choices.map((choice) => `(${choice.pattern})`).join("|"), "gu")
  return (text, alone = false) => {
    let moved = ""
    let done = 0
    const printed = printedStrings(text)
    pattern.lastIndex = 0
    for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
      const [found, ...groups] = match
      if (choices[groups.findIndex((group) => group !== undefined)]?.keep !== false) continue
      const end = match.index + found.length
      const scheme = ["file:", "file://"].find((each) => text.startsWith(each, match.index - each.length))
      moved += text.slice(done, match.index)
      if (scheme || (/%[0-9A-F]{2}/i.test(found) && !source.path.includes("%"))) {
        const path = encodeURI(target.windows ? target.path.replaceAll("\\", "/") : target.path)
        moved += `${scheme === "file:" ? "//" : ""}${target.windows && !path.startsWith("/") ? "/" : ""}${path}`
        done = pattern.lastIndex = end
        continue
      }
      // The run of `\` this text puts between names: one, or more in JSON printed inside it, where a lone `\n` is a
      // line's end. A whole drive (`C:`) has none of its own, so the one after it says.
      const names = `${found.replace(/^[\\/]+\??/, "")}${source.path.includes("\\") ? "" : /^\\*/.exec(text.slice(end, end + 16))![0]}`
      const run = source.windows ? Math.max(0, ...[...names.matchAll(/\\+/g)].map(([each]) => each.length)) : undefined
      const slash = run === 0 ? "/" : "\\".repeat(run ?? 1)
      moved += target.windows ? target.path.replaceAll("\\", slash) : target.path
      done = end
      if (source.windows !== target.windows) {
        const rest = below({ text, start: match.index, end, run, alone, printed: printed(match.index) }, target.windows ? "\\" : "/")
        moved += rest.text
        done = rest.end
      }
      pattern.lastIndex = Math.max(done, end)
    }
    return done ? moved + text.slice(done) : text
  }
}

/** The name of a value that is one path: `target_file`, `path`, `cwd`. */
const NAMES_PATH = /(?:path|file|folder|directory|dir|root|cwd)s?$/i

/**
 * `json`, a document or lines of them, with `move` applied to what each of its strings says; every byte outside a
 * string that changed stays. A string that is JSON itself (a call's arguments), or that holds some (what a command
 * printed), is rewritten the same way inside, so its own escapes stay right whatever the paths hold. A line a crash cut
 * short stays as it is, and the next is read from its own start.
 */
export function movedJson(json: string, move: Move): string {
  let moved = ""
  let done = 0
  let key = ""
  for (let open = json.indexOf('"'); open >= 0;) {
    const close = closing(json, open)
    if (json.charAt(close) !== '"') {
      // No string holds a line's end, so this one never closed.
      open = json.indexOf('"', close)
      continue
    }
    const was = said(json.slice(open, close + 1))
    if (was !== undefined) {
      const now = movedText(was, move, NAMES_PATH.test(key))
      if (now !== was) {
        moved += json.slice(done, open) + JSON.stringify(now)
        done = close + 1
      }
      if (/^\s*:/.test(json.slice(close + 1, close + 9))) key = was
    }
    open = json.indexOf('"', close + 1)
  }
  return done ? moved + json.slice(done) : json
}

/**
 * `text` with `move` applied, each JSON object or list in it as JSON: the whole of it, a line, or lines from a bracket
 * alone to the one that closes it, as `jq` prints them. Grok keeps a command's output after a line of its own
 * (`exit: 0`), so what a command prints is never the whole of a text there.
 */
function movedText(text: string, move: Move, alone: boolean): string {
  if (holdsJson(text)) return movedJson(text, move)
  let moved = ""
  let done = 0
  /** Where the last lines read as one document ended: when they weren't one, none that starts inside them is tried. */
  let tried = 0
  /** Where the last line that starts with each closing bracket is, by its indent and bracket. */
  let closings: Map<string, number> | undefined
  for (const { 0: line, 1: indent = "", 2: bracket, index } of text.matchAll(/^([ \t]*)([[{])[^\n]*/gm)) {
    if (index < done) continue
    let end = index + line.length
    if (!holdsJson(line)) {
      if (index < tried || !/^\s*[[{]\s*$/.test(line)) continue
      const close = `\n${indent}${bracket === "{" ? "}" : "]"}`
      closings ??= new Map(Array.from(text.matchAll(/\n[ \t]*[\]}]/g), (each) => [each[0], each.index]))
      if ((closings.get(close) ?? 0) < end) continue
      tried = end = text.indexOf(close, end) + close.length
      if (!holdsJson(text.slice(index, end))) continue
    }
    moved += move(text.slice(done, index)) + movedJson(text.slice(index, end), move)
    done = end
  }
  return done ? moved + move(text.slice(done)) : move(text, alone)
}

/** Where the string opened at `open` closes, or the line's end (or the text's) that comes first. */
function closing(json: string, open: number): number {
  let close = open + 1
  while (close < json.length && json.charAt(close) !== '"' && json.charAt(close) !== "\n")
    close += json.charAt(close) === "\\" && json.charAt(close + 1) !== "\n" ? 2 : 1
  return close
}

/** A string of JSON as it reads; undefined when it isn't one. */
function said(literal: string): string | undefined {
  try {
    return Said.safeParse(JSON.parse(literal)).data
  } catch {
    return undefined
  }
}

/** Whether `text` is a JSON object or list, as a call's arguments are. */
function holdsJson(text: string): boolean {
  if (!/^\s*[[{]/.test(text)) return false
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}
