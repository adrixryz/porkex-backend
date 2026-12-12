import assert from 'node:assert/strict'
import { createTestUser, withServer } from './helpers.mjs'

await withServer('local-transactions', async ctx => {
  const { user, expense } = await createTestUser(ctx, 'snapshot-owner@example.com')
  const ownerToken = ctx.state.token
  const created = await ctx.call('POST', '/api/transactions', {
    amount: 10.37,
    type: 'Expense',
    comment: 'Saved locally',
    date: '2025-05-12',
    categoryId: expense.id
  })
  assert.equal(created.status, 201)
  const other = await createTestUser(ctx, 'snapshot-other@example.com')
  assert.equal(
    (
      await ctx.call('POST', '/api/transactions', {
        amount: 20,
        type: 'Expense',
        categoryId: other.expense.id
      })
    ).status,
    201
  )
  ctx.state.token = ownerToken
  const snapshot = await ctx.call('GET', '/api/transactions/local?from=2026-11-17')
  assert.equal(snapshot.status, 200)
  assert.deepEqual(
    snapshot.data.items.map(({ id, amount, comment, userId }) => ({ id, amount, comment, userId })),
    [{ id: created.data.id, amount: 10.37, comment: 'Saved locally', userId: user.id }]
  )
  assert.equal(snapshot.data.ledger.accounts.length, 1)
  assert.equal(snapshot.data.ledger.accounts[0].id, `main-${user.id}`)
  assert.equal(snapshot.data.ledger.accounts[0].isMain, true)
  const anonymous = await fetch(`${ctx.base}/api/transactions/local`)
  assert.equal(anonymous.status, 401)
})
