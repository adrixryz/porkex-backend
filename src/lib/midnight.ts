import { prisma } from './prisma'
import { todayInZone } from './dates'
import { runDueRules } from './recurring'

// Find the first instant of the next calendar day, including 23/25-hour days
// and zones where the offset changes at midnight itself.
export function nextMidnight(zone: string, now = Date.now()) {
  const today = +todayInZone(zone, new Date(now))
  let low = Math.floor(now / 1000)
  let high = low + 48 * 3600
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2)
    if (+todayInZone(zone, new Date(middle * 1000)) === today) low = middle
    else high = middle
  }
  return high * 1000
}

const timers = new Map<number, NodeJS.Timeout>()
export function scheduleMidnight(userId: number, zone: string) {
  clearTimeout(timers.get(userId))
  const midnight = nextMidnight(zone)
  const timer = setTimeout(
    async () => {
      try {
        const current = await prisma.user.findUnique({
          where: { id: userId },
          select: { timeZone: true }
        })
        if (timers.get(userId) !== timer) return
        if (!current) {
          timers.delete(userId)
          return
        }
        scheduleMidnight(userId, current.timeZone)
        await runDueRules(userId, new Date(), current.timeZone)
      } catch (error) {
        if (timers.get(userId) === timer) scheduleMidnight(userId, zone)
        console.error('Recurring midnight update deferred to request recovery.', error)
      }
    },
    Math.max(1, midnight - Date.now())
  )
  timers.set(userId, timer.unref())
}

export async function startMidnightTimers() {
  const users = await prisma.user.findMany({
    where: { recurringRules: { some: { active: true } } },
    select: { id: true, timeZone: true }
  })
  for (const user of users) scheduleMidnight(user.id, user.timeZone)
}
