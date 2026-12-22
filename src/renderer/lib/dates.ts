const DAY = 86_400_000
const midnight = (ms: number): number => new Date(ms).setHours(0, 0, 0, 0)
/** Whole days between `ms` and today: 0 is today, 1 yesterday (rounded, so a clock change doesn't shift it). */
const daysAgo = (ms: number, now: number): number => Math.round((midnight(now) - midnight(ms)) / DAY)

/** "1:49 PM", or "13:49" where the system counts to 24. */
export const clock = (ms: number): string => new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })

/** As short as it can be told apart: "1:49 PM" today, "Mon" in the last week, "Dec 3", "Dec 3, 2025". */
export function shortWhen(ms: number, now = Date.now()): string {
  const d = daysAgo(ms, now)
  if (d <= 0) return clock(ms)
  const date = new Date(ms)
  if (d < 7) return date.toLocaleDateString('en', { weekday: 'short' })
  const sameYear = date.getFullYear() === new Date(now).getFullYear()
  return date.toLocaleDateString('en', { month: 'short', day: 'numeric', year: sameYear ? undefined : 'numeric' })
}

/** The heading a list sorted by date puts over `ms`: "Today", "Yesterday", "Last 7 days", then the month. */
export function dayGroup(ms: number, now = Date.now()): string {
  const d = daysAgo(ms, now)
  if (d <= 0) return 'Today'
  if (d === 1) return 'Yesterday'
  if (d < 7) return 'Last 7 days'
  const date = new Date(ms)
  const sameYear = date.getFullYear() === new Date(now).getFullYear()
  return date.toLocaleDateString('en', { month: 'long', year: sameYear ? undefined : 'numeric' })
}
