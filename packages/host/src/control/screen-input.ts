import type { ScreenInputEvent } from "../contracts/screen-view.js"

/**
 * A key position (`KeyboardEvent.code`) as Windows' set-1 scan code, `0xe0xx` for an extended key. Scan codes, not
 * virtual keys, so a game reading raw input or DirectInput gets the key it would from a keyboard, whatever the layouts
 * of the viewer and the device. Meta is the Windows key, as it sits on a PC keyboard.
 */
const SCAN_CODES = {
  Escape: 0x01, Digit1: 0x02, Digit2: 0x03, Digit3: 0x04, Digit4: 0x05, Digit5: 0x06, Digit6: 0x07, Digit7: 0x08,
  Digit8: 0x09, Digit9: 0x0a, Digit0: 0x0b, Minus: 0x0c, Equal: 0x0d, Backspace: 0x0e, Tab: 0x0f,
  KeyQ: 0x10, KeyW: 0x11, KeyE: 0x12, KeyR: 0x13, KeyT: 0x14, KeyY: 0x15, KeyU: 0x16, KeyI: 0x17, KeyO: 0x18,
  KeyP: 0x19, BracketLeft: 0x1a, BracketRight: 0x1b, Enter: 0x1c, ControlLeft: 0x1d, KeyA: 0x1e, KeyS: 0x1f,
  KeyD: 0x20, KeyF: 0x21, KeyG: 0x22, KeyH: 0x23, KeyJ: 0x24, KeyK: 0x25, KeyL: 0x26, Semicolon: 0x27,
  Quote: 0x28, Backquote: 0x29, ShiftLeft: 0x2a, Backslash: 0x2b, KeyZ: 0x2c, KeyX: 0x2d, KeyC: 0x2e, KeyV: 0x2f,
  KeyB: 0x30, KeyN: 0x31, KeyM: 0x32, Comma: 0x33, Period: 0x34, Slash: 0x35, ShiftRight: 0x36,
  NumpadMultiply: 0x37, AltLeft: 0x38, Space: 0x39, CapsLock: 0x3a, F1: 0x3b, F2: 0x3c, F3: 0x3d, F4: 0x3e,
  F5: 0x3f, F6: 0x40, F7: 0x41, F8: 0x42, F9: 0x43, F10: 0x44, NumLock: 0x45, ScrollLock: 0x46, Numpad7: 0x47,
  Numpad8: 0x48, Numpad9: 0x49, NumpadSubtract: 0x4a, Numpad4: 0x4b, Numpad5: 0x4c, Numpad6: 0x4d,
  NumpadAdd: 0x4e, Numpad1: 0x4f, Numpad2: 0x50, Numpad3: 0x51, Numpad0: 0x52, NumpadDecimal: 0x53,
  IntlBackslash: 0x56, F11: 0x57, F12: 0x58, F13: 0x64, F14: 0x65, F15: 0x66, F16: 0x67, F17: 0x68, F18: 0x69,
  F19: 0x6a, F20: 0x6b, F21: 0x6c, F22: 0x6d, F23: 0x6e, F24: 0x76, IntlRo: 0x73, IntlYen: 0x7d,
  NumpadEnter: 0xe01c, ControlRight: 0xe01d, NumpadDivide: 0xe035, PrintScreen: 0xe037, AltRight: 0xe038,
  Home: 0xe047, ArrowUp: 0xe048, PageUp: 0xe049, ArrowLeft: 0xe04b, ArrowRight: 0xe04d, End: 0xe04f,
  ArrowDown: 0xe050, PageDown: 0xe051, Insert: 0xe052, Delete: 0xe053, MetaLeft: 0xe05b, MetaRight: 0xe05c,
  ContextMenu: 0xe05d, AudioVolumeMute: 0xe020, AudioVolumeDown: 0xe02e, AudioVolumeUp: 0xe030,
  MediaPlayPause: 0xe022, MediaTrackNext: 0xe019, MediaTrackPrevious: 0xe010, MediaStop: 0xe024,
} as const satisfies Readonly<Record<string, number>>

/** Whether Windows has a scan code for this key position; a key without one is sent as the text it typed, if any. */
export function windowsScanCode(code: string): number | undefined {
  return isScanKey(code) ? SCAN_CODES[code] : undefined
}

function isScanKey(code: string): code is keyof typeof SCAN_CODES {
  return Object.hasOwn(SCAN_CODES, code)
}

const KIND = { move: 1, nudge: 2, down: 3, up: 4, wheel: 5, keyDown: 6, keyUp: 7, text: 8 } as const

/**
 * A viewer's events as the Windows helper's input batch (`mako-video input`, native/video-windows/mako-video.cpp):
 * five bytes each, big-endian, sent with one SendInput. A key Windows has no scan code for is left out.
 */
export function windowsInputBatch(events: readonly ScreenInputEvent[]): Uint8Array<ArrayBuffer> {
  const out: number[] = []
  const push = (kind: number, a: number, b: number) => out.push(kind, (a >> 8) & 0xff, a & 0xff, (b >> 8) & 0xff, b & 0xff)
  for (const event of events) {
    switch (event.t) {
      case "move":
        push(KIND.move, Math.round(event.x * 65535), Math.round(event.y * 65535))
        break
      case "nudge":
        push(KIND.nudge, event.dx & 0xffff, event.dy & 0xffff)
        break
      case "down":
      case "up":
        push(event.t === "down" ? KIND.down : KIND.up, event.b << 8, 0)
        break
      case "wheel":
        push(KIND.wheel, event.dx & 0xffff, event.dy & 0xffff)
        break
      case "key": {
        const scan = windowsScanCode(event.code)
        if (scan !== undefined) push(event.down ? KIND.keyDown : KIND.keyUp, scan, 0)
        break
      }
      case "text":
        for (let index = 0; index < event.text.length; index++) push(KIND.text, event.text.charCodeAt(index), 0)
        break
    }
  }
  return new Uint8Array(out)
}
