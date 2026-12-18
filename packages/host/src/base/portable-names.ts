/** Refuse aliases before a tree leaves a case-sensitive disk. Windows reserves device names even with extensions. */
export const nameKey = (name: string) => name.normalize("NFC").toUpperCase().normalize("NFC")

export function checkName(name: string): void {
  const stem = name.split(".", 1)[0]!.trimEnd()
  if (!name || /[. ]$|[<>:"/\\|?*]|[\uD800-\uDFFF]/u.test(name) || [...name].some((ch) => ch.charCodeAt(0) < 32)
    || Buffer.byteLength(name) > 255 || /^(con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])$/i.test(stem)) {
    throw new Error(`Rename "${name}" to a portable file name before transferring it.`)
  }
}
