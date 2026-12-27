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
 */

/**
 * Before a path from `/`: the start, whitespace (or the `\n`, `\r`, `\t` of printed JSON), a quote, `=`, `:`, `(`, `<`,
 * a backtick, or `file://`. A path inside a longer one (`/Volumes/b/Users/k/main` holding `/Users/k/main`) is never taken.
 */
const BEFORE = String.raw`(?<=^|[\s"'=:(<\x60]|\\[nrt]|file://)`
/** Before a drive or a share: anything but a letter or a digit, since no longer path can hold one. */
const BEFORE_DRIVE = String.raw`(?:(?<![A-Za-z0-9_\\])|(?<=\\[nrt]))`
/** After a path: its end, or a character no folder name continues with (`main` is not `main2` or `main.old`). */
const AFTER = String.raw`(?=$|[^\w.%-])`
/** Between two names of a Windows path, as text has it. */
const SEPARATOR = String.raw`(?:\\+|/)`
const Said = z.string()
/** What ends a name in a Windows path: what Windows allows in none, and the backtick text quotes code with. */
const NAME_END = /[\\/:*?"<>|`\p{Cc}]/u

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

/** What follows a folder in a text, rewritten, and where it ended there. */
type Below = { text: string; end: number }

/** The separators and names that follow a folder in `text` at `at`, each separator as `separator` writes it, up to the last one. */
function below(text: string, at: number, reads: (at: number) => number, separator: string): Below {
  let written = ""
  let end = at
  for (let start = at; ;) {
    const length = reads(start)
    // No name ends in a space, so a separator after one begins something else: another path, or an expression.
    if (!length || (start > at && /\s/.test(text.charAt(start - 1)))) return { text: written, end }
    written += text.slice(end, start) + separator
    end = start + length
    let next = end
    while (next < text.length && !NAME_END.test(text.charAt(next))) next++
    if (next === end || /\s/.test(text.charAt(end))) return { text: written, end }
    start = next
  }
}

/**
 * Rewrites text that names paths under `from` so it names them under `to`; undefined when both are one folder. A path
 * already under `to` stays, and of two folders one inside the other the longer is taken, so a rerun changes nothing
 * and a move back lands where it began.
 */
export function movedFolder(from: string, to: string): ((text: string) => string) | undefined {
  const source = folderOf(from)
  const target = folderOf(to)
  const key = ({ path, windows }: Folder) => (windows ? path.toLowerCase() : path.replace(/^\/private(?=\/(?:var|tmp|etc)\/)/, ""))
  if (!source.path || !target.path || key(source) === key(target)) return undefined
  const choices = [
    ...patternsOf(target).map((pattern) => ({ pattern, keep: true, size: target.path.length })),
    ...patternsOf(source).map((pattern) => ({ pattern, keep: false, size: source.path.length })),
  ].sort((left, right) => right.size - left.size)
  const pattern = new RegExp(choices.map((choice) => `(${choice.pattern})`).join("|"), "g")
  return (text) => {
    let moved = ""
    let done = 0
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
      // The run of `\` this text puts between names: one, or more in JSON printed inside it, where a lone `\n` is a line's end.
      const run = Math.max(0, ...[...found.replace(/^[\\/]+\??/, "").matchAll(/\\+/g)].map(([each]) => each.length))
      const width = run || 1
      const slash = source.windows ? (run ? "\\".repeat(run) : "/") : "\\"
      moved += target.windows ? target.path.replaceAll("\\", slash) : target.path
      done = end
      if (source.windows !== target.windows) {
        const reads = (at: number) => {
          if (text.charAt(at) === "/") return 1
          if (!source.windows) return 0
          let length = 0
          while (text.charAt(at + length) === "\\") length++
          return length === width ? length : 0
        }
        const rest = below(text, end, reads, target.windows ? "\\" : "/")
        moved += rest.text
        done = rest.end
      }
      pattern.lastIndex = Math.max(done, end)
    }
    return done ? moved + text.slice(done) : text
  }
}

/**
 * `json`, a document or lines of them, with `move` applied to what each of its strings says; every byte outside a
 * string that changed stays. A string that is JSON itself (a call's arguments) is rewritten the same way inside, so
 * its own escapes stay right whatever the paths hold.
 */
export function movedJson(json: string, move: (text: string) => string): string {
  let moved = ""
  let done = 0
  for (let open = json.indexOf('"'); open >= 0;) {
    let close = open + 1
    while (close < json.length && json.charAt(close) !== '"') close += json.charAt(close) === "\\" ? 2 : 1
    if (close >= json.length) break
    const was = said(json.slice(open, close + 1))
    if (was !== undefined) {
      const now = holdsJson(was) ? movedJson(was, move) : move(was)
      if (now !== was) {
        moved += json.slice(done, open) + JSON.stringify(now)
        done = close + 1
      }
    }
    open = json.indexOf('"', close + 1)
  }
  return done ? moved + json.slice(done) : json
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
