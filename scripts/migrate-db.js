const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { tmpdir } = require('node:os')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const run = promisify(execFile)
const { withDatabaseRetry } = require('./lib/deploy-retry')
const { loadEnvironment, databaseConfig, safeError, BACKEND_DIR } = require('./lib/database')
const { loadMigrations, readLedger, migrateDatabase } = require('./lib/migrations')
const { checkDatabaseSchema, initializeDatabase } = require('./lib/schema')

async function verifySnapshot(backup) {
  for (const [script, scriptArgs] of [
    ['backup-db.js', ['--output', backup]],
    ['verify-backup.js', [backup]]
  ]) {
    const result = await run(process.execPath, [path.join(__dirname, script), ...scriptArgs], {
      cwd: BACKEND_DIR,
      env: process.env,
      encoding: 'utf8'
    })
    process.stdout.write(result.stdout)
  }
}

async function main() {
  const args = process.argv.slice(2)
  const hook = args.length === 1 && args[0] === '--render'
  const deploy = hook || (args.length === 1 && args[0] === '--deploy')
  if (!deploy && (args.length !== 2 || args[0] !== '--backup' || !args[1]))
    throw new Error(
      'Usage: npm run db:deploy or npm run db:migrate -- --backup path/to/new-backup.db'
    )
  // Only a production Render build may trigger migrations implicitly.
  if (
    hook &&
    (process.env.RENDER !== 'true' ||
      process.env.RENDER_SERVICE_TYPE !== 'web' ||
      process.env.RENDER_GIT_BRANCH !== 'main' ||
      process.env.IS_PULL_REQUEST !== 'false')
  )
    return
  loadEnvironment()
  const config = databaseConfig({ mustExist: !deploy })
  if (hook && (!config.url.startsWith('libsql://') || !config.authToken))
    throw new Error('Render requires a Turso DATABASE_URL and TURSO_AUTH_TOKEN.')
  if (deploy) {
    const needsUpgrade = await withDatabaseRetry('Schema check', config, async client => {
      const objects = await client.execute(
        "SELECT 1 FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' LIMIT 1"
      )
      if (!objects.rows.length) {
        await initializeDatabase(client)
        console.log('Initialized empty database.')
        return false
      }
      const migrations = loadMigrations()
      const applied = await readLedger(client, migrations)
      if (applied?.length === migrations.length) {
        await checkDatabaseSchema(client)
        console.log('Schema verified. No pending migrations.')
        return false
      }
      return true
    })
    if (!needsUpgrade) return
  }
  const backup = deploy
    ? path.join(
        process.env.RENDER === 'true' ? tmpdir() : path.join(BACKEND_DIR, 'prisma', 'backups'),
        `before-deploy-${randomUUID()}.db`
      )
    : path.resolve(BACKEND_DIR, args[1])
  console.log('Creating and verifying the pre-migration snapshot.')
  await verifySnapshot(backup)
  const result = await withDatabaseRetry('Migration', config, migrateDatabase)
  console.log(`Applied ${result.applied} migrations; ${result.total} total.`)
  await withDatabaseRetry('Post-migration schema check', config, checkDatabaseSchema)
}

main().catch(error => {
  console.error(safeError(error))
  process.exitCode = 1
})
