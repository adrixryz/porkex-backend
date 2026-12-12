# Porkex — Backend

REST API v1.2.0 for Porkex, a personal finance tracker with accounts, savings goals, transactions, categories, daily/weekly/monthly/yearly budgets, recurring payments and analytics. Built with Express, TypeScript and Prisma, using local SQLite or hosted Turso. Supports account language and time zone preferences, transaction CSV imports/exports and atomic full account-data JSON backups/restores.

The interface is maintained in [porkex-web-app](https://github.com/adrixryz/porkex-web-app).

## Account midnight and offline recurrence

The server schedules the next local midnight for active users while the process is running. Authenticated requests catch up missed days after sleep. The account time zone defines the day. A new or rescheduled rule first runs strictly after its save day, retaining the original day-of-month anchor. Within each day income precedes expenses. Confirmed movements survive rule edits and deletions.

Offline saves carry an `effectiveDay` in the account calendar. During FIFO replay, `X-Porkex-Through-Day` limits catch-up to the oldest unsent rule change so that a profile probe cannot run a stale schedule. Pending rules are addressed by their owner-scoped client ID until their numeric ID is available.

## Run locally

Use Node 26.12.1 (see `.node-version`), or a compatible patched Node 24.22.1+. Copy [.env.example](.env.example) to `.env`, keep the local database URL and replace `JWT_SECRET` with a long random secret.

```bash
npm ci
npm run db:apply
npm run dev
```

The API runs on [localhost:3000](http://localhost:3000); [GET /health](http://localhost:3000/health) checks its database connection. Sign Up is enabled by default.

## Fresh demo data

For a disposable database, recreate the schema and seed a demo account with 24 months of sample data. **This deletes all Porkex accounts and data in the configured database.** No separate `db:apply` step is needed.

```bash
npm run db:reset
```

Default demo login: `seed@porkex.test` / `porkex123`. Override these with `SEED_EMAIL` and `SEED_PASSWORD`. The demo includes active, archived and excluded accounts; empty, funded and completed goals; transfers and balance corrections; ordered categories and tags; income/expense favorites; daily, weekly, monthly and yearly budgets across two accounts; and daily/weekly/monthly/yearly recurring rules with paused, skipped and edited occurrences.

## Production build

```bash
npm run build
npm start
```

Configure `DATABASE_URL`, `TURSO_AUTH_TOKEN` when using Turso, a private stable `JWT_SECRET` and the allowed frontend `CORS_ORIGINS` using `.env.example`. Install with `npm ci` before building. Run matching frontend/backend revisions. `/health` must return `{"status":"ok","db":"up"}`. Never seed demo credentials or run `db:reset` as an automatic deployment step.

### Automatic Render deployment

Use `npm ci && npm run build` with npm lifecycle scripts enabled and start with `npm start`. The backend postbuild hook runs the deployment workflow on Render web services building `main` outside pull request previews. It requires a `libsql://` Turso URL and token. Local builds and API restarts skip it. Other hosts can invoke `npm run db:deploy` explicitly against their configured database.

An empty database is initialized without seed data. A current database is checked without rewriting it. Pending upgrades first create and restore-verify a unique SQLite snapshot. Migration checks, schema updates and ledger changes run in a transaction. A failed check stops the deployment. Check the build logs for `Applied ... migrations` or `No pending migrations`. A later app deployment failure cannot undo an already committed database upgrade.

Render build snapshots are temporary. Keep a separate durable backup before release. Local `db:deploy` saves snapshots under `prisma/backups/`. Keep migrations compatible with the running version during rolling deployments and pause writes for incompatible changes.

### Manual migration

Existing v1.0.0 databases use the preserved `prisma/baselines/1.0.0.prisma` baseline and immutable incremental migrations. Stop the API and other writers before upgrading. The following command creates and independently verifies a new backup before applying pending migrations in a transaction; keep a separate secure copy of the backup.

```bash
npm run db:migrate -- --backup prisma/backups/before-upgrade.db
```

The backup path must not exist. Check the selected `DATABASE_URL` before running the command, especially for Turso. A schema mismatch, invalid migration history, failed integrity check or backup failure aborts the upgrade. `npm run db:apply` initializes an empty database or preserves an already current one; application startup never migrates or resets. `npm run db:reset` is destructive and is only for disposable development data.

Migration 003 assigns `America/Lima` to existing users without rewriting transaction dates. Registration accepts an IANA `timeZone` preference, falling back to the client zone header and then Lima. Authenticated requests use the stored zone even when the device travels. Change it via `PUT /api/profile` with the usual edit stamp. Full backups include this preference, and older version 1 backups without it restore with Lima.
