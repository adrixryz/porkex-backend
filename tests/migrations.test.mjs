import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createClient } from '@libsql/client'
import schema from '../scripts/lib/schema.js'
import migrations from '../scripts/lib/migrations.js'
import retry from '../scripts/lib/deploy-retry.js'

if (!process.env.PORKEX_MIGRATION_TEST_DIR) {
  const directory = mkdtempSync(join(tmpdir(), 'porkex-migration-'))
  try {
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
      stdio: 'inherit',
      env: { ...process.env, PORKEX_MIGRATION_TEST_DIR: directory }
    })
    process.exitCode = child.status ?? 1
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
  process.exit(process.exitCode)
}

const client = createClient({
  url: `file:${join(process.env.PORKEX_MIGRATION_TEST_DIR, 'upgrade.db').replace(/\\/g, '/')}`,
  intMode: 'bigint'
})
try {
  await schema.initializeDatabase(client, { schemaPath: resolve('prisma/baselines/1.0.0.prisma') })
  await client.execute(
    "INSERT INTO User (name,email,password) VALUES ('Owner','owner@example.test','hash')"
  )
  await client.execute(
    "INSERT INTO Account (id,userId,name,openingBalance,isMain) VALUES ('main-1',1,'Main',12345,1)"
  )
  const before = await client.execute('SELECT * FROM User')
  await assert.rejects(schema.checkDatabaseSchema(client), /Database is not ready/)
  const backup = join(process.env.PORKEX_MIGRATION_TEST_DIR, 'before.db')
  const upgrade = spawnSync(process.execPath, ['scripts/migrate-db.js', '--backup', backup], {
    cwd: resolve('.'),
    encoding: 'utf8',
    env: {
      ...process.env,
      DATABASE_URL: `file:${join(process.env.PORKEX_MIGRATION_TEST_DIR, 'upgrade.db').replace(/\\/g, '/')}`,
      TURSO_AUTH_TOKEN: ''
    }
  })
  assert.equal(upgrade.status, 0, upgrade.stderr)
  assert.match(upgrade.stdout, /Restore verified/)
  assert.match(upgrade.stdout, /Applied 3 migrations/)
  await schema.checkDatabaseSchema(client)
  const after = (await client.execute('SELECT * FROM User')).rows[0]
  assert.equal(after.language, 'en')
  assert.equal(after.timeZone, 'America/Lima')
  for (const [key, value] of Object.entries(before.rows[0])) assert.equal(after[key], value)
  assert.equal(
    (await client.execute('SELECT openingBalance FROM Account')).rows[0].openingBalance,
    12345n
  )
  assert.equal((await migrations.migrateDatabase(client)).applied, 0)
  await client.execute("UPDATE _PorkexSchemaMigration SET checksum='corrupt'")
  await assert.rejects(schema.checkDatabaseSchema(client), /checksum/)
  await assert.rejects(migrations.migrateDatabase(client), /checksum/)
  assert.equal(
    (await client.execute('SELECT openingBalance FROM Account')).rows[0].openingBalance,
    12345n
  )
  console.log('PASS migrations: v1.0.0 upgrade, data preservation, replay and checksum refusal')
} finally {
  client.close()
}

const intermediate = createClient({
  url: `file:${join(process.env.PORKEX_MIGRATION_TEST_DIR, 'intermediate.db').replace(/\\/g, '/')}`,
  intMode: 'bigint'
})
function deploy(mode = '--deploy', extra = {}) {
  const dir = process.env.PORKEX_MIGRATION_TEST_DIR
  return spawnSync(process.execPath, ['scripts/migrate-db.js', mode], {
    encoding: 'utf8',
    env: {
      ...process.env,
      TMP: dir,
      TEMP: dir,
      TMPDIR: dir,
      RENDER: 'true',
      RENDER_SERVICE_TYPE: 'web',
      RENDER_GIT_BRANCH: 'main',
      IS_PULL_REQUEST: 'false',
      DATABASE_URL: `file:${join(dir, 'intermediate.db').replace(/\\/g, '/')}`,
      TURSO_AUTH_TOKEN: '',
      ...extra
    }
  })
}
try {
  await schema.initializeDatabase(intermediate, {
    schemaPath: resolve('prisma/migrations/001_recurring_tags/schema.prisma')
  })
  await migrations.createLedger(intermediate, migrations.loadMigrations().slice(0, 1))
  await intermediate.execute(
    "INSERT INTO User (name,email,password) VALUES ('Owner','owner2@example.test','hash')"
  )
  await intermediate.execute(
    "INSERT INTO Category (id,name,type,userId) VALUES (1,'Food','Expense',1)"
  )
  await intermediate.execute(
    "INSERT INTO Tag (id,userId,name,normalizedName,position) VALUES ('tag',1,'Home','home',0)"
  )
  await intermediate.execute(
    "INSERT INTO RecurringRule (id,userId,categoryId,amount,type,description,startDate,nextDate,updatedAt) VALUES (1,1,1,100,'Expense','Rent','2027-01-01','2027-01-01','2026-01-01')"
  )
  await intermediate.execute("INSERT INTO RecurringTag (ruleId,tagId) VALUES (1,'tag')")
  for (const extra of [
    { RENDER: 'false' },
    { IS_PULL_REQUEST: 'true' },
    { RENDER_GIT_BRANCH: 'feature' }
  ]) {
    assert.equal(deploy('--render', extra).status, 0)
  }
  assert.match(deploy('--render').stderr, /requires a Turso/)
  // Simulate an integrity failure after the ALTERs. Neither the DDL nor
  // migration history may survive a failed transaction.
  await assert.rejects(
    migrations.migrateDatabase({
      async transaction(mode) {
        const tx = await intermediate.transaction(mode)
        const execute = tx.execute.bind(tx)
        tx.execute = sql => (sql === 'PRAGMA integrity_check' ? { rows: [] } : execute(sql))
        return tx
      }
    }),
    /Integrity check failed/
  )
  assert.equal((await migrations.readLedger(intermediate)).length, 1)
  assert.equal(
    (await intermediate.execute('PRAGMA table_info(User)')).rows.some(r => r.name === 'language'),
    false
  )
  const upgrade = deploy()
  assert.equal(upgrade.status, 0, upgrade.stderr)
  assert.match(upgrade.stdout, /Restore verified/)
  assert.match(upgrade.stdout, /Applied 2 migrations/)
  const repeat = deploy()
  assert.equal(repeat.status, 0, repeat.stderr)
  assert.match(repeat.stdout, /No pending migrations/)
  assert.equal(
    readdirSync(process.env.PORKEX_MIGRATION_TEST_DIR).filter(
      file => file.startsWith('before-deploy-') && file.endsWith('.db')
    ).length,
    1
  )
  await schema.checkDatabaseSchema(intermediate)
  assert.equal((await intermediate.execute('SELECT tagId FROM RecurringTag')).rows[0].tagId, 'tag')
  assert.equal((await intermediate.execute('SELECT language FROM User')).rows[0].language, 'en')
  assert.equal(
    (await intermediate.execute('SELECT timeZone FROM User')).rows[0].timeZone,
    'America/Lima'
  )
  await intermediate.execute("UPDATE _PorkexSchemaMigration SET checksum='corrupt'")
  assert.match(deploy().stderr, /checksum mismatch/)
  console.log('PASS migrations: upgrade from the first incremental schema preserves recurring tags')
} finally {
  intermediate.close()
}

const config = {
  url: `file:${join(process.env.PORKEX_MIGRATION_TEST_DIR, 'retry.db').replace(/\\/g, '/')}`,
  intMode: 'bigint'
}
const previous = createClient(config)
try {
  await schema.initializeDatabase(previous, {
    schemaPath: resolve('prisma/migrations/002_language/schema.prisma')
  })
  await migrations.createLedger(previous, migrations.loadMigrations().slice(0, 2))
  await previous.execute(
    "INSERT INTO User (name,email,password) VALUES ('Owner','retry@example.test','hash')"
  )
} finally {
  previous.close()
}
const connections = new Set()
const result = await retry.withDatabaseRetry('Migration', config, async db => {
  connections.add(db)
  if (connections.size === 1) throw new TypeError('fetch failed')
  if (connections.size === 2) {
    const transaction = db.transaction.bind(db)
    db.transaction = async mode => {
      const tx = await transaction(mode)
      const commit = tx.commit.bind(tx)
      tx.commit = async () => {
        await commit()
        throw new TypeError('fetch failed', {
          cause: Object.assign(new Error('disconnected'), { code: 'UND_ERR_SOCKET' })
        })
      }
      return tx
    }
  }
  return migrations.migrateDatabase(db)
})
assert.equal(connections.size, 3)
assert.equal(result.applied, 0)
let attempts = 0
await assert.rejects(
  retry.withDatabaseRetry('Validation', config, async db => {
    attempts++
    await schema.checkDatabaseSchema(db)
    assert.equal((await db.execute('SELECT timeZone FROM User')).rows[0].timeZone, 'America/Lima')
    assert.equal((await migrations.readLedger(db)).length, 3)
    throw new Error('checksum mismatch')
  }),
  /checksum mismatch/
)
assert.equal(attempts, 1)
console.log(
  'PASS connection loss before migration and after commit preserves data and applies the change once'
)
