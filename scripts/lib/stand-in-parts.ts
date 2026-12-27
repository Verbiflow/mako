/**
 * The parts one of the core's openers takes, for a test of its own wiring: what the test gives is real, and whatever
 * else the opener reads as it starts is a stand-in.
 */

/** A part a test of the core's own wiring never gives, as the core reads it: each read of it, and each call, another such part. */
interface StandInPart {
  (): StandInPart
  readonly [key: string]: StandInPart
}

/** A stand-in for such a part: any read of it answers with itself, and a call with another. */
function standInPart(): StandInPart {
  // SAFETY: the proxy answers every read with itself and every call with another stand-in, as `StandInPart` says.
  return new Proxy(function standIn() {}, {
    get: (_target, key, self) => {
      if (key === "then") return undefined
      if (key === Symbol.toPrimitive) return () => "stand-in"
      if (key === Symbol.iterator || key === Symbol.asyncIterator) return function* none() {}
      if (key === "toJSON") return () => null
      return self
    },
    apply: () => standInPart(),
    construct: () => ({}),
  }) as StandInPart
}
const standIn = standInPart()

/** `given` as the part it names, and a stand-in for whatever else of it is read. */
export function partOf<T extends object>(given: Partial<T>): T {
  const known = new Map(Object.entries(given))
  // SAFETY: what the test needs of the part is given; anything else read of it is a stand-in, as `standInPart` says.
  return new Proxy(given, {
    get: (_target, key) => (known.has(String(key)) ? known.get(String(key)) : standIn),
    set: (_target, key, value) => {
      known.set(String(key), value)
      return true
    },
  }) as T
}

/** The parts an opener takes: those `given`, and a stand-in for each other it reads. */
export function partsOf<T extends object>(given: Partial<T>): T {
  const known = new Map(Object.entries(given))
  // SAFETY: every part not given is a stand-in that answers whatever the opener reads of it as it starts.
  return new Proxy(given, { get: (_target, key) => (known.has(String(key)) ? known.get(String(key)) : standIn), has: () => true }) as T
}
