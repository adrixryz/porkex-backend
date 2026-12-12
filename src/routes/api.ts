import { scheduleMidnight } from '../lib/midnight'
import { catchUp } from './catchUp'
import { Router } from 'express'
import { AuthRequest, authMiddleware } from '../middleware/auth'
import { tagsRouter } from './tags'
import { movementCsvRouter } from './movementCsv'
import { comparisonsRouter } from './comparisons'
import { occurrencesRouter } from './occurrences'
import { invalidateRecurring } from '../lib/recurring'
import { prisma } from '../lib/prisma'
import { isDayString, parseDay, isTimeZone, todayInZone } from '../lib/dates'
import { favoritesRouter } from './favorites'
import { accountsRouter } from './accounts'
import { dashboardRouter } from './dashboard'
import { analyticsRouter } from './analytics'
import { transactionsRouter } from './transactions'
import { categoriesRouter } from './categories'
import { budgetsRouter } from './budgets'
import { recurringRouter } from './recurring'
import { profileRouter } from './profile'
import { backupRouter } from './backup'
const router = Router()

// Apply auth middleware to ALL routes in this file
router.use(authMiddleware)

router.use(async (req: AuthRequest, res, next) => {
  // Old clients still send their device zone. Only the saved preference defines today.
  const deviceZone = req.get('X-Porkex-Time-Zone')
  if (deviceZone !== undefined && !isTimeZone(deviceZone))
    return res.status(400).json({ error: 'Invalid time zone.' })
  res.locals.today = todayInZone(res.locals.timeZone)
  // Replay stops at the oldest offline rule change. Otherwise even the
  // initial profile probe could publish tomorrow's old template before a PUT.
  const effective = req.path.startsWith('/recurring') ? req.body?.effectiveDay : undefined
  const through = req.get('X-Porkex-Through-Day') ?? effective
  if (
    (effective !== undefined &&
      (!isDayString(effective) || parseDay(effective)! > res.locals.today)) ||
    (through !== undefined && !isDayString(through))
  )
    return res.status(400).json({ error: 'Invalid recurring change date.' })
  const limit = through && parseDay(through)
  res.locals.throughDay = limit && limit < res.locals.today ? limit : res.locals.today
  res.locals.effectiveDay = effective ? parseDay(effective) : res.locals.today
  const clientPath = /^\/recurring\/client\/([A-Za-z0-9_-]{1,64})(?=\/|$)/.exec(req.path)
  if (clientPath) {
    const rule = await prisma.recurringRule.findFirst({
      where: { userId: req.userId!, clientId: clientPath[1] },
      select: { id: true }
    })
    if (!rule) return res.status(404).json({ error: 'Recurring rule not found.' })
    req.url = '/recurring/' + rule.id + req.url.slice(clientPath[0].length)
  }
  if (
    !['GET', 'HEAD'].includes(req.method) &&
    (req.path.startsWith('/recurring') || /^\/categories\/\d+$/.test(req.path))
  ) {
    invalidateRecurring(req.userId!)
    res.once('finish', () => invalidateRecurring(req.userId!))
  }
  if (
    ['POST', 'PUT'].includes(req.method) &&
    (req.path === '/recurring' ||
      req.path === '/profile' ||
      req.path.startsWith('/backup/') ||
      req.path.startsWith('/recurring/'))
  ) {
    res.once('finish', () => {
      if (res.statusCode >= 300) return
      if (req.path.startsWith('/recurring')) scheduleMidnight(req.userId!, res.locals.timeZone)
      else
        void prisma.user
          .findUnique({ where: { id: req.userId! }, select: { timeZone: true } })
          .then(user => {
            if (user) scheduleMidnight(req.userId!, user.timeZone)
          })
          .catch(error => console.error('Failed to schedule midnight update.', error))
    })
  }
  await catchUp(req, res)
  next()
})

router.use(movementCsvRouter)
router.use(backupRouter)
router.use(accountsRouter)
router.use('/favorites', favoritesRouter)
router.use('/tags', tagsRouter)
router.use('/analytics', comparisonsRouter)
router.use('/recurring', occurrencesRouter)

router.use(dashboardRouter)
router.use(analyticsRouter)
router.use(transactionsRouter)
router.use(categoriesRouter)
router.use(budgetsRouter)
router.use(recurringRouter)
router.use(profileRouter)

export default router
