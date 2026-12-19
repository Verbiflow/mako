/**
 * The protobuf wire format, read as far as Antigravity's stored steps need it: a field's number and type, a varint,
 * length-delimited bytes, and anything else skipped. It reads as `@bufbuild/protobuf`'s `BinaryReader` does, errors
 * included (`test-proto-wire` in scripts/test-providers.ts holds the two together). That package has no entry for its
 * reader alone, and its index brought 420 KB of descriptors, registries and JSON formats into every host's start,
 * which read none of them.
 */

export const WIRE = { varint: 0, bit64: 1, delimited: 2, startGroup: 3, endGroup: 4, bit32: 5 } as const

export class WireReader {
  pos = 0
  readonly len: number
  readonly #buf: Uint8Array

  constructor(buf: Uint8Array) {
    this.#buf = buf
    this.len = buf.length
  }

  /** A field's number and wire type. */
  tag(): [number, number] {
    const tag = this.uint32()
    const field = tag >>> 3
    const type = tag & 7
    if (field <= 0 || type > 5) throw new Error(`illegal tag: field no ${field} wire type ${type}`)
    return [field, type]
  }

  /** An unsigned 32-bit varint; the upper bytes of one written as 64 bits are read and dropped. */
  uint32(): number {
    let value = 0
    for (let index = 0; index < 10; index++) {
      const byte = this.#byte()
      if (index < 5) value |= (byte & 0x7f) << (7 * index)
      if (!(byte & 0x80)) return value >>> 0
    }
    throw new Error("invalid varint")
  }

  /** An unsigned 64-bit varint as a number: exact to 2^53, past it rounded as `Number` rounds the integer. */
  uint64(): number {
    let value = 0
    for (let index = 0; index < 7; index++) {
      const byte = this.#byte()
      value += (byte & 0x7f) * 2 ** (7 * index)
      if (!(byte & 0x80)) return value
    }
    let wide = BigInt(value)
    for (let index = 7; index < 10; index++) {
      const byte = this.#byte()
      wide |= BigInt(byte & 0x7f) << BigInt(7 * index)
      if (!(byte & 0x80)) return Number(BigInt.asUintN(64, wide))
    }
    throw new Error("invalid varint")
  }

  /** A length-delimited value, as a view of the message's bytes. */
  bytes(): Uint8Array {
    const length = this.uint32()
    const start = this.pos
    this.pos += length
    this.#bounds()
    return this.#buf.subarray(start, this.pos)
  }

  /** Steps over one value of `type`; a group to its end tag, which must name `field`. */
  skip(type: number, field?: number): void {
    switch (type) {
      case WIRE.varint:
        while (this.#byte() & 0x80) {
          // Each byte with its high bit set is followed by another.
        }
        break
      case WIRE.bit64:
        this.pos += 8
        break
      case WIRE.bit32:
        this.pos += 4
        break
      case WIRE.delimited:
        this.pos += this.uint32()
        break
      case WIRE.startGroup:
        for (;;) {
          const [inner, innerType] = this.tag()
          if (innerType === WIRE.endGroup) {
            if (field !== undefined && inner !== field) throw new Error("invalid end group tag")
            break
          }
          this.skip(innerType, inner)
        }
        break
      default:
        throw new Error(`cant skip wire type ${type}`)
    }
    this.#bounds()
  }

  #byte(): number {
    if (this.pos >= this.len) throw new RangeError("premature EOF")
    return this.#buf[this.pos++]!
  }

  #bounds(): void {
    if (this.pos > this.len) throw new RangeError("premature EOF")
  }
}
