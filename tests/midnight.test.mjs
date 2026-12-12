import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
process.env.DATABASE_URL = 'file::memory:'
delete process.env.TURSO_AUTH_TOKEN
const require = createRequire(import.meta.url)
require('ts-node/register/transpile-only')
const { nextMidnight } = require('../src/lib/midnight')
for (const [zone, instant, expected] of [
  ['America/Lima', '2026-12-13T04:59:59.999Z', '2026-12-13T05:00:00Z'],
  ['America/Lima', '2026-12-13T05:00:00Z', '2026-12-14T05:00:00Z'],
  ['America/New_York', '2026-03-08T05:00:00Z', '2026-03-09T04:00:00Z'],
  ['America/New_York', '2026-11-01T04:00:00Z', '2026-11-02T05:00:00Z'],
  ['Asia/Kathmandu', '2026-12-12T17:00:00Z', '2026-12-12T18:15:00Z']
])
  assert.equal(nextMidnight(zone, Date.parse(instant)), Date.parse(expected))
console.log('PASS account midnight including 23 and 25 hour days')
