import { usageHour, type AccountUsageAnswer } from "@mako/protocol/account-usage"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/**
 * What the account holds of its places for the phone's Settings › Usage fixture and its test: a Mac and a cloud
 * machine, a month of hours, and the plans each last read.
 */
export function phoneUsageAnswer(now: number, spendOnly = false): AccountUsageAnswer {
  const hours = (sources: number, seed: number): [number, number, number, number, number, number][] => {
    const rows: [number, number, number, number, number, number][] = []
    for (let back = 0; back < 30 * 24; back += 3) {
      const hour = usageHour(now - back * HOUR)
      const wave = (Math.sin((back + seed) / 17) + 1.2) * (back % 24 < 9 ? 0.2 : 1)
      for (let source = 0; source < sources; source++) {
        const tokens = Math.round(wave * (180_000 + source * 90_000))
        const cost = Number((wave * (0.42 - source * 0.12)).toFixed(4))
        rows.push([hour, source, tokens, cost, source === 1 ? cost : 0, Math.max(1, Math.round(wave * 6))])
      }
    }
    return rows
  }
  return {
    places: [
      {
        id: "device-studio",
        kind: "device",
        digest: {
          name: "Studio Mac",
          at: now - MINUTE,
          sources: ["Claude Code", "Codex", "Mako: Commit messages"],
          hours: hours(3, 0),
          limits: spendOnly ? [] : [
            {
              harness: "claude",
              account: "personal@example.com",
              plan: "max",
              readAt: now - 3 * MINUTE,
              windows: [
                { usedPercent: 42, windowMinutes: 300, resetsAt: now + 2 * HOUR + 13 * MINUTE },
                { usedPercent: 18, windowMinutes: 10_080, resetsAt: now + 3 * DAY + 4 * HOUR },
                { usedPercent: 81, windowMinutes: 10_080, resetsAt: now + 3 * DAY + 4 * HOUR, scope: "Opus" },
              ],
            },
            {
              harness: "claude",
              account: "team@example.com",
              plan: "team",
              readAt: now - 12 * MINUTE,
              windows: [
                { usedPercent: 12, windowMinutes: 300, resetsAt: now + 3 * HOUR + 40 * MINUTE },
                { usedPercent: 44, windowMinutes: 10_080, resetsAt: now + 5 * DAY },
              ],
            },
            {
              harness: "codex",
              account: "personal@work.example",
              plan: "plus",
              readAt: now - 2 * MINUTE,
              windows: [
                { usedPercent: 34, windowMinutes: 300, resetsAt: now + 48 * MINUTE },
                { usedPercent: 92, windowMinutes: 10_080, resetsAt: now + 2 * DAY + 6 * HOUR },
              ],
            },
          ],
        },
      },
      {
        id: "machine:refactor",
        kind: "machine",
        digest: {
          name: "Refactor the composer",
          at: now - 32 * MINUTE,
          sources: ["Claude Code", "Codex"],
          hours: hours(2, 9),
          limits: spendOnly ? [] : [
            {
              harness: "claude",
              account: "work@example.com",
              plan: "pro",
              readAt: now - 35 * MINUTE,
              windows: [
                { usedPercent: 60, windowMinutes: 300, resetsAt: now + 4 * HOUR },
                { usedPercent: 100, windowMinutes: 10_080, resetsAt: now + DAY + 2 * HOUR },
              ],
            },
            {
              harness: "codex",
              account: "codex@example.com",
              plan: "pro",
              readAt: now - 30 * MINUTE,
              windows: [{ usedPercent: 23, windowMinutes: 10_080, resetsAt: now + 4 * DAY }],
            },
            {
              harness: "cursor",
              account: "developer@example.com",
              plan: "Team",
              readAt: now - 30 * MINUTE,
              windows: [{ usedPercent: 37, windowMinutes: 43_200, resetsAt: now + 25 * DAY }],
            },
          ],
        },
      },
    ],
  }
}
