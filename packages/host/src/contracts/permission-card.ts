/**
 * What the desktop's permission card shows (`electron/permission-card.ts` decides it, `src/permission-card/page.ts`
 * draws it): the grant it's on, each grant's state, and which way the System Settings list is from the card.
 */
export type GrantStep = "accessibility" | "screen-recording"

export interface CardState {
  /** `drag`: waiting for the person to drag the app in; `granted`: that grant just landed; `done`: both are on; `reopen`: System Settings closed with the grant still off. */
  phase: "drag" | "granted" | "done" | "reopen"
  step: GrantStep
  steps: Array<{ step: GrantStep; label: string; granted: boolean }>
  title: string
  line: string
  side: "left" | "right" | "up"
  /** The app's icon as a data URL, drawn in the card; the drag carries the app bundle itself. */
  icon?: string
}

/** What the card's page asks of the desktop: start dragging the app, close the card, or open System Settings again. */
export type CardAsk = "drag" | "close" | "reopen"

export const PERMISSION_CARD_CHANNEL = "mako:permission-card"
