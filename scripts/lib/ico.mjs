/** An ICO holding PNG-compressed entries, with 256 pixels encoded as zero in the directory. */
export function icoFile(entries) {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(entries.length, 4)
  const directory = []
  let offset = header.length + entries.length * 16
  for (const { size, png } of entries) {
    const record = Buffer.alloc(16)
    record.writeUInt8(size === 256 ? 0 : size, 0)
    record.writeUInt8(size === 256 ? 0 : size, 1)
    record.writeUInt16LE(1, 4)
    record.writeUInt16LE(32, 6)
    record.writeUInt32LE(png.length, 8)
    record.writeUInt32LE(offset, 12)
    offset += png.length
    directory.push(record)
  }
  return Buffer.concat([header, ...directory, ...entries.map((entry) => entry.png)])
}
