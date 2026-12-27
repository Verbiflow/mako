/** Refuse aliases before a tree leaves a case-sensitive disk. Windows reserves device names even with extensions. */
export const nameKey = (name: string) => name.normalize("NFC").toUpperCase().normalize("NFC")

/** Whether Windows refuses `name`: a character or a length it can't hold, a dot or space at its end, or a device's name. */
export function reservedOnWindows(name: string): boolean {
  const stem = name.split(".", 1)[0]!.trimEnd()
  return !name || name.length > 255 || /[. ]$|[<>:"/\\|?*]/.test(name) || [...name].some((ch) => ch.charCodeAt(0) < 32)
    || /^(con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])$/i.test(stem)
}

/**
 * `name` as Windows compares it, letter by letter: one whose capital is two letters, or an ASCII one it isn't, is its
 * own there (`straße` and `STRASSE` are two files).
 */
export function windowsKey(name: string): string {
  return name.replace(/[^A-Z]/g, (letter) => {
    const capital = letter.toUpperCase()
    return capital.length === 1 && (letter <= "\x7f" || capital > "\x7f") ? capital : letter
  })
}

export function checkName(name: string): void {
  if (reservedOnWindows(name) || /[\uD800-\uDFFF]/u.test(name) || Buffer.byteLength(name) > 255) {
    throw new Error(`Rename "${name}" to a portable file name before transferring it.`)
  }
}
