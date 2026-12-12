import assert from 'node:assert/strict'
import { withServer, createTestUser } from './helpers.mjs'

await withServer('edit-order', async ctx => {
  const { expense } = await createTestUser(ctx)
  const payload = { amount: 10, type: 'Expense', categoryId: expense.id }
  const created = await ctx.call('POST', '/api/transactions', payload)
  const path = `/api/transactions/${created.data.id}`
  const now = Date.now()
  const older = {
    ...payload,
    amount: 20,
    mutationId: 'a',
    editedAt: new Date(now + 1000).toISOString()
  }
  const newer = {
    ...payload,
    amount: 30,
    mutationId: 'b',
    editedAt: new Date(now + 2000).toISOString()
  }
  assert.equal((await ctx.call('PUT', path, newer)).data.syncStatus, 'applied')
  const delayed = await ctx.call('PUT', path, older)
  assert.equal(delayed.status, 200)
  assert.equal(delayed.data.syncStatus, 'superseded')
  assert.equal(delayed.data.amount, 30)
  assert.equal((await ctx.call('PUT', path, newer)).data.syncStatus, 'applied')
  const tie = await ctx.call('PUT', path, { ...newer, mutationId: 'c', amount: 40 })
  assert.equal(tie.data.amount, 40)
  assert.equal((await ctx.call('PUT', path, newer)).data.amount, 40)
  assert.equal((await ctx.call('PUT', path, { ...payload, mutationId: null })).status, 428)
  const clockRejected = await ctx.call('PUT', path, {
    ...newer,
    editedAt: new Date(now + 600_000).toISOString()
  })
  assert.equal(clockRejected.status, 400)
  assert.equal(clockRejected.data.code, 'DEVICE_CLOCK_AHEAD')
  const parallel = await Promise.all([
    ctx.call('PUT', path, { ...older, mutationId: 'parallel-old' }),
    ctx.call('PUT', path, { ...newer, mutationId: 'z', amount: 50 })
  ])
  assert(parallel.every(result => result.status === 200))
  const list = await ctx.call('GET', '/api/transactions')
  assert.equal(list.data.items[0].amount, 50)

  // The local edit happened before reconnection and therefore before the database insert.
  const clientId = 'offline-create'
  const offline = await ctx.call('POST', '/api/transactions', { ...payload, clientId })
  assert.equal(offline.status, 201)
  const offlinePath = '/api/transactions/' + offline.data.id
  const edit = {
    ...payload,
    originalClientId: clientId,
    mutationId: 'offline-edit',
    amount: 12,
    editedAt: new Date(now - 60000).toISOString()
  }
  const mismatch = await ctx.call('PUT', offlinePath, {
    ...edit,
    mutationId: 'wrong-create',
    originalClientId: 'other'
  })
  assert.equal(mismatch.data.syncStatus, 'superseded')
  assert.equal((await ctx.call('PUT', offlinePath, edit)).data.amount, 12)
  const stale = await ctx.call('PUT', offlinePath, {
    ...edit,
    mutationId: 'stale-edit',
    amount: 20,
    editedAt: new Date(now - 90000).toISOString()
  })
  assert.equal(stale.data.syncStatus, 'superseded')
  assert.equal(stale.data.amount, 12)
})
