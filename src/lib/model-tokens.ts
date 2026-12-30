/** Only complete, exact catalog entries become chips. Leave code and unknown IDs byte for byte alone. */
export function modelTokens(text: string, labels: ReadonlyMap<string, string>) {
  const tokens: { start: number; raw: string }[] = []
  if (!labels.size || !(text.includes("model:") || text.includes("harness:"))) return tokens
  let code = ""
  for (const match of text.matchAll(/`+|^ {0,3}~{3,}|(?<![^\s,([{"'“‘])(?:model|harness):[\w%.'!()*~-]+(?:\/[\w%.'!()*~-]+)?/gm)) {
    let raw = match[0].trimStart()
    if (raw.startsWith("`") || raw.startsWith("~")) {
      if (!code) code = raw
      else if (raw === code || (code.length >= 3 && raw.startsWith(code))) code = ""
      continue
    }
    if (code || !/^[\s,.;:!?)}\]"'”’]?$/.test(text.charAt(match.index + raw.length))) continue
    // Try the full ID first. A dot, bang or closing parenthesis can also belong to an ID.
    if (!labels.has(raw)) raw = raw.replace(/[.!)']+$/, "")
    if (labels.has(raw)) tokens.push({ start: match.index, raw })
  }
  return tokens
}
