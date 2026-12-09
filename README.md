# Gatekeeper

Next.js 16 + TypeScript + Tailwind 4 + shadcn/ui on the web, a separate Node server in `server/`, Postgres 18 in Docker, and email-and-password sign-in with Better Auth.

There is one `.env`, at the repo root. The web app, the server and the Postgres container all read it. `.env.example` documents every setting.

## Layout

```
app/                    Next.js App Router: pages and route handlers
  api/auth/[...all]/    Better Auth's endpoints (sign-up, sign-in, session, sign-out)
  api/v1/               the web app's own API (api/v1/server: an example that calls the server)
  sign-in/ sign-up/     the auth pages (components/auth-form.tsx)
  dashboard/            redirects a signed-in user into their first site
  [org]/[site]/         a site's pages (Overview first); [org]/… holds org-level pages
components/
  ui/                   shadcn components (npx shadcn@latest add <name>)
  shell/ controls/      the app shell (sidebar, switcher, top bar) and the control bar
  charts/ metrics/      the chart wrapper with the decision rail; tiles, provenance, empty states
  overview/             the Site Overview's sections
  readiness/            AI Readiness: the checks, robots.txt per crawler, page structure scores
  actions/              allow / block AI crawlers through Cloudflare: the access cell, the preview dialog, the setup panel
  traffic/              Traffic: each source's count, the chart by platform, landing pages, key events; connecting GA4
  account/              the account page: personal access tokens for AI assistants
lib/
  data/                 what pages read, from the server (same types); fixtures/ only for tests and DEMO_DATA=1
  url-state.ts          date range, compare and filters, kept in the URL
  auth.ts               Better Auth on the server, getSession()
  auth-client.ts        Better Auth in the browser
  db.ts                 the Postgres pool (app role), for Better Auth only
  server.ts             callServer(): the web app → server client
  tenancy.ts pages.ts   typed calls to the server's /internal endpoints
  access-tokens.ts      personal access tokens (the account page) and the /mcp URL
  api-data.ts           fails to compile when server/src/api/contract.ts and lib/data/types.ts differ
server/                 the api, the worker and the collector, three processes (npm workspace)
  src/index.ts          starts the api; lists its HTTP endpoints
  src/worker.ts         starts the worker: background jobs from the queue
  src/collector.ts      starts the collector: the public ingest endpoint (POST /v1/events)
  src/app.ts            routes requests to src/routes/ and the modules below
  src/tenant.ts         the only way to tenant data: access checks + RLS context
  src/url-norm.ts       url_norm@1, the URL normalization
  src/pages.ts          pages, created the first time a URL is seen
  src/crawlers/         AI crawler registry, user-agent classifier, IP-range verification, AI referrers
  src/collector/        the collector's rules: ingest event v1, site keys, rate limits
  src/cloudflare/       Cloudflare API client: token checks, zones, AI-crawler requests, WAF custom rules (allow / block)
  src/engine/           AI answer engines (OpenAI, Anthropic, Perplexity; two add-ons) and citation / mention extraction
  src/jobs/             the pg-boss queue: queues, enqueue in a transaction, handlers
  src/connections/      Cloudflare connections by pasted API token; GA4 connections by Google OAuth
  src/ingest/           Cloudflare backfill and pulls, collector batches: raw → facts; keys, status, verify
  src/archive/          BD cPanel archives: FTP(S) client, log parser, the daily pull
  src/sitefetch/        AllSight's own fetcher: robots.txt / llms.txt / sitemap / HTML readers, the headless renderer, the daily job
  src/readiness/        the AI Readiness checks (readiness@1), page structure scores (page_score@1), robots.txt in other screens
  src/tag/              the tracking tag (beta): the collector's /v1/tag and /v1/tag.js, sessions, jobs, rollups, setup API, Traffic readers
  src/answers/          analysis profiles, prompts, schedules, run now, budget, runs, analysis, citations, competitors
  src/ga4/              Google OAuth and the GA4 Admin / Data APIs: reports, the deriver, the sync jobs, access tokens
  src/rollups/          dirty windows and the rollups dashboards read
  src/decisions/        decisions and their before/after evidence
  src/actions/          Cloudflare actions: preview, apply, verify, undo, reconcile, requests, the audit log
  src/api/              the reads behind lib/data: query, scope, facets, annotations, overview
  src/mcp/              the MCP server for AI assistants (/mcp), personal access tokens and OAuth
  src/vault.ts          credentials: envelope encryption (log.ts keeps secrets out of logs)
  src/outbound.ts       calls to hosts users typed (a site, an FTP server): public addresses only
  src/blobs.ts          object storage for raw bodies (filesystem in dev)
  src/reference.ts      ref data: platforms, sources, engines, metric definitions
  src/config.ts         its settings, from .env
  src/migrate.ts        the migration runner
  src/smoke.ts          the walking skeleton end to end (npm run smoke -w server)
  src/seed-local.ts     a local database seeded like production (npm run seed:local -w server)
  src/ingest-smoke.ts   the collector end to end (npm run ingest:smoke -w server)
  src/testing/          fixtures and helpers for the tests and the smoke run
  src/*.test.ts         tests (node --test)
  var/                  git-ignored: the dev key file and object storage
tag/                    the tracking tag's script (src/tag.js) and its build (build.mjs → dist/tag.js, committed)
migrations/             SQL, applied in filename order
db/                     Postgres: compose.yml and the first-boot role setup
.superset/              Superset workspace scripts
```

### How the web app and the server talk

The server listens on `SERVER_HOST:SERVER_PORT` (127.0.0.1:4050 by default) and isn't public. The web app finds it from the same `.env` values and calls it from server code with `callServer()` (`lib/server.ts`), sending `SERVER_INTERNAL_TOKEN` in the `x-internal-token` header. The server refuses `/internal/*` calls without it.

The web app checks who's signed in; the server trusts the `userId` it's given, and decides what that user may see. `GET /health` on the server needs no token.

Background work (Cloudflare pulls, prompt runs, rollups, collector batches, archive pulls) runs in the **worker** (`server/src/worker.ts`), a second process with no HTTP port. The api hands it work through the job queue, in Postgres (Jobs, below).

The **collector** (`server/src/collector.ts`) is the third process and the only public one: client sites send it their AI traffic at `POST /v1/events` (Server-side logs, below). It listens on `COLLECTOR_HOST:COLLECTOR_PORT` (127.0.0.1, port `SERVER_PORT` + 500 by default), serves nothing but `/v1/events`, the tracking tag's `/v1/tag` and `/v1/tag.js`, and `/health` (no `/internal` route), and only validates and queues: the worker does the rest.

The web app reads its data through `lib/data/`: every function calls its `/internal` endpoint, which answers in the UI's own types (`lib/data/types.ts`; the server keeps an identical copy in `server/src/api/contract.ts`, and `lib/api-data.ts` fails to compile when they differ). `server/src/index.ts` lists the endpoints and their functions. A user sees exactly their organizations, clients and sites, and lands on their first site.

**Demo data.** The fixtures in `lib/data/fixtures/` are for tests and for a demo: with `DEMO_DATA=1` in `.env` (off by default) the demo tenants (Acme Agency, Northwind Coffee) appear after each user's real organizations, named "(demo data)", every page of theirs labelled "Demo data", and only their sites read fixtures (`lib/data/demo.ts`). Without it, nothing in the app is a fixture number: a site with no data yet shows its empty state (never seen, awaiting first data, or a true zero).

Tenant data (organizations, clients, sites, pages and everything under them) is read only through the server, so the checks and the row-level security context exist in one place. The web app's own Postgres pool is for Better Auth. From server code, after checking the session, call the typed wrappers:

```ts
const session = await getSession();
if (!session) redirect("/sign-in");
const { organizations, clients, sites } = await listOrganizations(session.user.id); // lib/tenancy.ts
```

## Local setup

```sh
cp .env.example .env      # fill in the passwords, DB_SERVER_PASSWORD included (openssl rand -hex 32),
                          # BETTER_AUTH_SECRET (openssl rand -base64 32) and SERVER_INTERNAL_TOKEN (openssl rand -hex 32)
npm install
npm run db:up             # start Postgres and wait until it is healthy
npm run db:migrate
npm run roles -w server   # the server's database role (already there on a fresh volume; safe to repeat)
npm run keygen -w server  # the credentials key file, server/var/credentials.kek (never overwritten)
npm run server:dev        # server on http://127.0.0.1:4050 (GET /health)
npm run worker:dev -w server  # the worker: Cloudflare pulls, prompt runs, rollups, collector batches
npm run collector:dev -w server  # the collector on http://127.0.0.1:4550 (POST /v1/events, GET /health)
npm run dev -- --port 3050   # web app on http://localhost:3050
```

Then create an account at http://localhost:3050/sign-up. To see the app as the product owner does, seed the organization `example-agency` (nine made-up sites, a key each, and a few days of collector events on two of them) for that account: `npm run seed:local -w server -- --email you@example.com` (`--reset` makes it again).

The main checkout uses 3050 (web), 4050 (server) and 5434 (Postgres), so it runs next to other projects on their defaults.

## Auth

Better Auth (`lib/auth.ts`), email and password, sessions in a cookie. Its tables are in the `auth` schema (`migrations/*_auth.sql`).

- In a server component: `const session = await getSession()` (`lib/auth.ts`).
- In a route handler: `await auth.api.getSession({ headers: request.headers })`.
- In a client component: `authClient.useSession()` (`lib/auth-client.ts`).

Adding a Better Auth plugin that needs tables or columns:

1. Add the plugin to `lib/auth.ts` (before `nextCookies()`, which stays last).
2. Make an empty migration: `npm run db:migrate:new -- <plugin>`.
3. Let Better Auth's CLI write the SQL into it: `npx auth@latest generate --config lib/auth.ts --output migrations/<that file>`.
4. Read the file, then run `npm run db:migrate`.

Never use `npx auth migrate`: the app role can't change the schema.

## Tenancy

**Organization → Client → Site** (`docs/planning/DECISIONS.md` D2). The organization is the account: an agency or a business. The **client is the tenant**: every row of tenant data carries `client_id`, and nobody sees a client's rows without access to that client. A direct business has one client, made with the organization and hidden in the UI (`is_default`).

Roles (`ref.roles`): `owner`, `admin`, `specialist` and `viewer` are staff in an organization (`core.org_memberships`), on all its clients or listed ones; `client_viewer` is a client's own user (`core.client_memberships`). Whoever creates an organization owns it.

Three layers keep clients apart:

1. **Keys.** `client_id` leads every key, and children point at parents with composite foreign keys such as `(client_id, site_id)`, so a row can't reference another client's site.
2. **The server's tenant helper** (`server/src/tenant.ts`). `withTenant(userId, target, fn)` reads the user's access (`core.member_access()`), answers 404 for what they can't see and 403 for a role that isn't enough, then runs `fn` in a transaction. Queries still filter by `client_id`.
3. **Row-level security**, enabled and forced on every tenant table (`core`, `raw`, `facts`, `rollup`, `ops`, `vault`, partitions included). The policy reads the `app.client_ids` setting (organization-level tables: `app.organization_ids`), which the helper sets with `set_config(…, true)`, so it lasts only until the end of the transaction and never follows a pooled connection into the next request. **No setting means no rows**, never all of them.

A new tenant table gets the same policy (in `vault`, `to secrets_rw`):

```sql
alter table core.things enable row level security, force row level security;
create policy tenant on core.things to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));
```

Jobs act for no user: they run in `inTenant({ organizationIds: [], clientIds: [clientId] }, …)` with the client id from their job data. The one place a job looks across tenants (the hourly sync finding live connections) is `ops.live_connections()`, a `SECURITY DEFINER` function that returns ids only.

`npm run test -w server` runs the leak suite (`server/src/tenancy.test.ts`) against this workspace's Postgres, so `npm run db:up` and `npm run db:migrate` first. It makes two users with their own organizations, runs the whole walking skeleton for one of them (a Cloudflare backfill, a prompt run, a decision, on fixtures) so every tenant table holds rows to protect, and checks that the other reaches none of them through any endpoint or the helper; that every table with a `client_id` (in any schema) has RLS enabled and forced; that partitions are reachable only through their parent; that the web app's role can't reach the vault; and that every tenant table reads as empty with no setting. It deletes what it made.

Pages are normalized URLs on a site (`url_norm@1`, `server/src/url-norm.ts`; rules in `docs/planning/backend/contract-for-ui.md` §4a). Code that sees a URL calls `ensurePage()` (`server/src/pages.ts`) inside a tenant transaction; the page is created the first time.

## Database

- **Three roles.** The **owner** (`POSTGRES_USER`) owns the schema and runs migrations. The **app** role (`DB_APP_USER`) is what the web app connects as: it can read and write rows but can't create, alter or drop anything. Its privileges come from a group role, `app_rw`, so migrations can grant to it by name. The **server** role (`DB_SERVER_USER`) is what the api and the worker connect as: `app_rw`'s rows plus `secrets_rw`, the credentials vault, which the web app's role can't even see (`docs/planning/backend/05` §6).
- **Existing databases (one-time step).** A volume created before the server role existed doesn't have it. Add `DB_SERVER_USER` and `DB_SERVER_PASSWORD` to `.env` (or re-run `.superset/setup.sh`, which does it all), then `npm run db:migrate`, `npm run roles -w server` and `npm run keygen -w server`. Until then the server connects as `DB_APP_USER`: everything works except storing credentials, which says what to do.
- **Table grants are automatic.** Anything the owner creates is readable and writable by `app_rw`. A migration that creates a new schema must still run `grant usage on schema <name> to app_rw`.
- **Schemas.** `auth`: Better Auth. `ref`: global reference data (roles, platforms, the crawler registry, engines, prices, decision categories, metric definitions), read-only for the app, so each `ref` table's migration revokes `insert, update, delete` from `app_rw`; the rows come from the TypeScript registries (`npm run ref:sql -w server` prints them; `reference.test.ts` fails when they drift). `core`: operational tenant data. `vault`: encrypted credentials, `secrets_rw` only. `access`: personal access tokens and OAuth apps, grants and tokens for the MCP server (hashes only), `secrets_rw` only. `raw`, `facts`, `rollup`, `ops`: the derived-data zones (Data, below). `pgboss`: the job queue. Every table with a `client_id`, in any schema, is under row-level security (Tenancy).
- **Partitions.** High-volume tables (runs, attempts, answer facts, page rollups) are partitioned by month. The app role can't make partitions, so the owner's `ops.ensure_partitions()` (`SECURITY DEFINER`, only the tables listed in `ops.partitioned_tables`) does; the server calls it before writing a new month (`server/src/partitions.ts`), and the worker keeps three months ahead. Each partition gets the tenant policy and no grants: rows are reached through the parent.
- **Migrations** are plain SQL in `migrations/`, applied in filename order, each in a transaction. Never edit one that has already run; the runner compares checksums and refuses. Applied ones are recorded in `migrations.applied`.
- Every network login needs a password (SCRAM-SHA-256). Postgres is published on `127.0.0.1` only.

## Jobs and the worker

The queue is [pg-boss](https://pgboss.io) 12, in Postgres (`docs/planning/backend/03` §5). Its schema comes from a migration (pg-boss's own SQL), so the runtime starts it with `migrate: false` and nothing that needs DDL; upgrading pg-boss to a new schema version means a new migration from `pg-boss plans migrate`.

- **Enqueue in the transaction that causes the work**: `enqueue(tx, "cf.pull", data)` (`server/src/jobs/boss.ts`). The job exists only if the transaction commits: no dual writes.
- **Queues** (`jobs/boss.ts`, handlers in `jobs/handlers.ts`): `cf.backfill` and `cf.pull` (Cloudflare history and windows), `cf.sync` (hourly: yesterday and today again), `rollup.window` (dirty windows; at most one queued per site and source), `answers.schedule` (hourly: each site's slot for the day, its samples spread across the site's day), `runs.execute` and `answers.analyze` (prompt runs), `maint.partitions` (daily), `ingest.events` (one per collector batch), `ingest.close` (hourly: closes yesterday for sites with a key), `archive.pull` and `archive.sync` (daily: cPanel archives), `alerts.evaluate` (every 10 minutes: alerts) and `alerts.notify` (an alert opened or resolved), `sitefetch.site` and `sitefetch.sync` (daily at 05:10 UTC, and "Check now": robots.txt, llms.txt, sitemaps and watched pages, then the readiness results), `tag.events` (one per tracking-tag request with AI-referred events), `tag.counts` (a site's tag counts, once a minute) and `tag.close` (hourly: closes yesterday for tagged sites), `actions.verify`, `actions.reconcile` (every 10 minutes) and `actions.sync` (daily at 05:40 UTC): allow / block through Cloudflare, `ga4.backfill`, `ga4.pull` and `ga4.sync` (every 3 hours: the last 15 days of each GA4 property).
- **Every job is idempotent**: a pull replaces its window; a run's id exists before the provider call, and a finished run is left alone. Re-running any job changes nothing (`pipeline.test.ts`).
- **Retries.** Provider failures the code understands (429, 5xx, timeouts) are retried by the job itself after the provider's `Retry-After` or an exponential backoff with jitter (`jobs/retry.ts`): up to 4 attempts per run, 6 per Cloudflare window. Anything else throws, and pg-boss retries it with backoff.
- **Cloudflare's GraphQL limit** (300 queries per 5 minutes per token) is shared by every job in the worker (`providers.ts`). One worker process in R1; with several, the limiter moves to Postgres.

## AI answers: engines and schedules

- **Engines** (`server/src/engine/`, D6): `openai.luna.search`, `anthropic.haiku.search` and `perplexity.sonar.search` by default; `openai.chatlatest.search` and `anthropic.sonnet.search` are paid add-ons, offered but not ticked. Each has a request builder, a provider-specific citation parser (never invents a URL) and "did it search?"; every attempt is one immutable envelope (`engine/call.ts`). Keys: `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `PERPLEXITY_API_KEY`; an engine without its key fails its runs as `no_api_key`. Tests run on fixtures; `src/engine/smoke.ts --engine=<id>` makes one real call when the key is set (`--record` keeps the body as a fixture). Prices are `engine/prices.ts`, dated (`ref.llm_prices`; a change is a new migration).
- **Schedules** (`answers/schedule.ts`): per prompt, daily or weekly (a weekday, site time), 1–10 runs per engine per slot (core 3, extended 1, D7). `answers.schedule` makes each site's slot batch once (unique per site-local day) with the samples spread across the day; a run reserves its worst-case cost against the client's monthly cap atomically before calling (D8), and a run past the cap fails as `budget_exhausted` without a call. Pausing, rewording or rescheduling a prompt drops its queued scheduled runs before they call.
- **Screens** read the rollups: `rollup.answer_day`, `citation_url_day` and `mention_day`. Rates are k of n runs with a Wilson interval per engine; pooled over prompts with a prompt-cluster bootstrap (`answers/stats.ts`).

## Plans and billing: entitlements

AllSight itself has no plans or billing. Before the things a plan could limit (a new client, a new site, a prompt becoming active, an AI run about to call a provider) the server asks `server/src/entitlements.ts`, inside the same transaction, and after each AI run it reports the run's cost there. By default the answer is always yes and usage goes nowhere: a self-hosted copy is limited only by each client's monthly AI budget. `ALLSIGHT_ENTITLEMENTS`, an absolute path to a module exporting `{ name, check, recordUsage }`, replaces that default; allsight.io's billing (plans, trials, allowances, pay-as-you-go) is such a module and lives outside this repository. A refusal reaches the person as a `402` with the plan's own words; a refused run ends as failed with the plan's code. An implementation only reads and writes the database in the caller's transaction; payment providers are called from its own jobs. `entitlements.test.ts` covers the default, loading a module, and refusals.

## Credentials

Connection credentials (a client's pasted Cloudflare API token, later OAuth tokens) are encrypted in the server before they reach Postgres (`server/src/vault.ts`, `05` §1): a fresh data key per secret, AES-256-GCM, wrapped by a key-encryption key that lives in a file, not in `.env` (`CREDENTIALS_KEK_FILE`; `npm run keygen -w server`). The ciphertext is bound to its client, connection, provider and key version. Decrypted values are `Secret`s, which print as `[secret]`, and `server/src/log.ts` scrubs them from anything logged. Tokens never go into job data, API answers or raw records; the UI sees the last four characters. Keep the key file out of git and backups of `.env`, and don't lose it.

## Data: raw, facts, rollups

AllSight keeps what it received, derives typed facts from it, and builds the dashboards' numbers from the facts (`docs/planning/backend/04` §3, §11.5):

- **raw** (append-only): every Cloudflare response (`raw.connector_pulls`), every provider call for a prompt run (`raw.run_attempts`), every collector event (`raw.ingest_events`), every cPanel archive fetched (`raw.archive_pulls`, its AI lines only) and every request AllSight's own fetcher made (`raw.site_fetches`), with the bodies in object storage (`server/src/blobs.ts`: gzipped, keyed by SHA-256 under `clients/<client_id>/`; the filesystem in dev, `BLOB_DIR`).
- **facts**: derived from the stored raw bodies, never a live call, by versioned derivers, and replaced per window: Cloudflare rows per hour × path × user agent × status; server-side log requests (`facts.log_requests`: crawler, verification, page, status); an answer's response, citations (own URLs linked to the site's pages) and mentions; each host's robots.txt versions and their parsed lines (`facts.robots_snapshots`, `facts.robots_lines`), and each day's readiness checks and watched-page scores (`facts.readiness_checks`, `facts.page_scores`), small enough per site and day that the Readiness screen reads them directly.
- **rollups**: what dashboards read, never facts. A producer marks the (site, source, local day) windows it touched as dirty in the same transaction as its facts; `rollup.window` recomputes each window whole, so a recompute matches a rebuild from scratch. Days are in the site's timezone. `rollup.source_coverage_day` says which days are final, partial or a gap, and why: the `gaps`, `partial` and `dataThrough` in API answers.

## Server-side logs: the collector and the cPanel archive

Client sites send AllSight their AI traffic themselves (D20, D23): the BD widget (`collectors/bd/`) and `@allsight/next` (`packages/allsight-next/`) send **ingest events v1** (`docs/design/ingest-event-v1.md`, the contract: changing it means v2) to the collector, and for BD sites the daily cPanel archive pull fills in what the widget can't see. Both feed the `logs` source (measured): the same facts and rollups as Cloudflare, so the query API and the Overview show them with no UI change.

- **Site keys** (`/internal/ingest/keys/create | list | revoke`): `as_live_` + 32 base62 characters, shown once. Postgres keeps the SHA-256 (`core.ingest_keys`) and an encrypted copy in the vault, which "Verify installation" calls the BD widget with. A revoked key stops working within a minute (the collector's cache).
- **The collector** (`collector/app.ts`) answers `202` (queued), `400 {error, detail}` naming the first bad field, `401` (no, unknown or revoked key), `413` (over 64 KB), `429` with `Retry-After` (token buckets per IP and per key, `COLLECTOR_RATE_*`), and `503` when Postgres is down (nothing is accepted that isn't durable). It drops events older than 7 days or more than 10 minutes ahead (counted), truncates a person's IP to /24 (IPv6 /48) and keeps only their `utm_*` parameters and their referrer's origin before anything is stored, drops headers outside the contract's allowlist, and logs counts only, never a key or a body.
- **Processing** (`ingest.events`, `ingest/events.ts`): raw events (a retransmitted event once), then `log_requests@1` (`ingest/derive.ts`): the registry crawler, verified by its operator's IP ranges or reverse DNS (cached, looked up outside the transaction; a crawler's full IP is kept only when verified), the AI platform of a referral, the page through `url_norm`. Test events are recorded on the key and never counted. `ops.ingest_counters` counts accepted, duplicate, test and dropped events per hour.
- **Status and verify** (`/internal/ingest/status`, `/internal/ingest/verify`): the collector is "receiving", "silent for N hours" or "never seen". For a BD site, verify calls the widget's `status` and `test` actions on the site's own host (HTTPS, public addresses only) and waits for the test event; for `@allsight/next`, it reports the last test event.
- **The cPanel archive** (`/internal/connections/bd-archive/create | check | get | disconnect`, `archive/`; the form on the site's Setup → Server logs page): an FTP(S) account, its password in the vault. Daily (`archive.sync`, 06:40 UTC) and on connect, `archive.pull` fetches this month's and last month's `<host>-ssl_log-<Mon>-<Year>.gz` and keeps only AI crawler lines (as written) and AI-referral lines (redacted); human lines are counted and never stored. For the days its files cover whole, the rollup reads the archive instead of the collector, never both (contract C13). Until then a BD collector day is partial, "rendered pages only": the widget can't see LiteSpeed's 403s, static files or `.htaccess` redirects.
- **Which source the charts read**: a site's crawler numbers come from its logs once they hold a day, else from Cloudflare (`api/sources.ts` `crawlerSource`). Crawlers that failed verification are left out of the counts.

### A cPanel FTP account for the archives

The site's main FTP login reads the whole cPanel account, TLS keys and session files included (`bd-agentic-dev-kit/knowledge/filesystem/CPANEL_ACCOUNT_LAYOUT.md`). Give AllSight its own account, limited to the logs:

1. cPanel → **Files → FTP Accounts** → *Add FTP Account*: log in `allsight`, a long generated password, and **Directory** `logs` (cPanel suggests `public_html/allsight`: replace it with `logs`, which is next to `public_html` in the account's home). Quota: unlimited is fine; AllSight only reads.
2. The account lands straight in `logs/`, so the archives are at its root: AllSight looks in `logs` and then `.` and keeps the one that has them. The user name is `allsight@<domain>`.
3. Use the FTP server's own host name if its certificate doesn't match the site's name: cPanel's FTP often serves the server's certificate (for example `dirapp79.directorysecure.com`). Explicit FTPS (AUTH TLS on port 21) is the default; plain FTP only with `tls: "none"`, when the server offers nothing else.
4. If the host doesn't allow FTP accounts outside `public_html`, the main FTP login works with directory `logs`: store it knowing what it can read, and replace it when you can.

cPanel appends each day's lines to the month's archive when it processes the logs (once or a few times a day, server time), so today is never complete in the archive: the collector covers it.

### Checking it end to end

`npm run ingest:smoke -w server` makes a site and a real key, POSTs a sample v1 batch to a collector over HTTP, reads the rows back through the query API, then pulls the same requests as a cPanel archive from a fake FTP server and shows the same numbers. It runs everything in its own process, on queues of its own. With `-- --live` it uses the running api, collector and worker instead (the Run button) and waits for the worker. It deletes what it made unless `-- --keep`.

## The tracking tag (beta)

One script line on a client's site measures **people arriving from AI assistants** (D5, W5-H): where they land, the pages they open next and the key events the site marks. It can't see crawlers (they don't run JavaScript): server logs stay the crawler source. Contract: tag event v1 (`docs/design/tag-event-v1.md`), separate from ingest event v1.

```html
<script defer src="https://allsight.example.com/v1/tag.js" data-tag="as_tag_…"></script>
```

- **The script** (`tag/src/tag.js`, no dependencies, ~2.3 KB gzipped): sends each page view's path (never the query), the referrer's origin and the landing URL's `utm_source`, plus key events (`allsight("event", "signup")` or `data-allsight-event="…"` on a clicked element), each as one small `fetch(keepalive)` after the page's own work. It stores nothing on the device and reads no cookie (only an opt-out a visitor asks for, `allsight("optout")`), sends nothing with Global Privacy Control, follows single-page apps' `pushState`, and never throws. `data-consent="required"` makes it wait for the site's consent banner: `allsight("consent", true)`, Google Consent Mode (`analytics_storage`) or IAB TCF v2 (purposes 1 and 8). `node tag/build.mjs` rebuilds `tag/dist/tag.js` (committed; `script.test.ts` fails when it is stale and runs the script on a fake page).
- **The collector** (`tag/collector.ts`) serves the script (`GET /v1/tag.js`, cached an hour, gzipped) and takes `POST /v1/tag` (`text/plain`, 16 KB, 25 events). The tag id is public: it counts only hits from the site's hostnames (others are counted and named on the setup page), drops bots and automated browsers, and in consent mode drops events without consent. The visitor is an HMAC of site, IP and user agent with a salt made in memory each UTC day and never stored; a page view an AI assistant referred starts a visit (a random session id) that the visitor's next page views and key events join for 30 minutes. Only those, and verification tests, are queued (`tag.events`); everyone else's page views are hourly counts (`tag.counts`, once a minute per site, a quiet site's first hit at once). No IP, user agent or visitor key is ever queued or stored. Limits: `TAG_RATE_*` / `TAG_BURST_*`.
- **The worker**: `tag.events` stores raw events (`raw.tag_events`), rebuilds the touched visits (`facts.tag_sessions`, `tag_sessions@1`: landing page through `url_norm`, platform, device, page views, key events) and marks their days dirty (source `tag`); `rollup.tag_page_day` and `rollup.tag_event_day` are recomputed per day with the source's coverage (final once the tag was alive that day or after; partial today; a gap when silent, paused or before the tag). `tag.close` (hourly) closes yesterday.
- **Setup** (`/[org]/[site]/setup/sources/tag`, `/internal/tag/get | create | settings | verify`): owners and admins create the tag and choose its mode; the snippet per platform (HTML, Google Tag Manager, WordPress, Brilliant Directories, Shopify, Webflow, Next.js); **Verify** opens the site with `?allsight_verify=<code>`, which makes the tag send one test hit whatever the consent, and polls until it arrives; health (last hit, 14 days, what was dropped and why, other hostnames); and what it measured. Traffic reads the rollups through `server/src/tag/traffic.ts`.
- **Legal**: even a tag that stores nothing reads from the visitor's browser (ePrivacy Art. 5(3), EDPB Guidelines 2/2023), so the mode is the site owner's call; get legal review before enabling it on EU sites (D17).

## Alerts and the portfolio

`alerts.evaluate` (every 10 minutes, `server/src/alerts/`) runs each live site's "Needs attention" rules, the Overview's own (`api/overview.ts` `attention()`, plus the logs and budget rules in `alerts/rules.ts`), and records what they found in `core.alerts`: a new item opens an alert, one still there moves its "last seen", one gone is resolved, and the same rule firing again later is a new alert, so each has a history. Read marks are per user (`core.alert_reads`). The inbox is `/[org]/alerts` (`/internal/alerts/list | read`); the portfolio (`/[org]`, `/internal/portfolio`) shows each site's worst open alert next to its numbers, read with one query per metric across the organization's sites.

**Email hook.** Each opened or resolved alert queues one `alerts.notify` job in the same transaction. AllSight has no mailer yet: one registers with `onAlert(notifier)` (`alerts/notify.ts`) when the worker starts and receives the alert, its site and organization, and the people who can see it (with their emails). Until one is registered the job does nothing.

## Cloudflare actions: allow / block AI crawlers

On a site connected to Cloudflare, owners and admins can block or allow an AI crawler (the whole site, a folder or a page) from Crawlers and the Page profile (D15, `server/src/actions/`, `components/actions/`). Everyone else asks: a request an owner or admin applies or dismisses on Setup → Sources → Cloudflare.

- **AllSight's own rules.** Each site gets at most two WAF custom rules in its zone, found by their `ref` (`allsight_<site>_allow`, a `skip` of the rest of the zone's custom rules for requests Cloudflare verifies as a known bot, `cf.client.bot`, so a faked user agent never skips the client's rules; and `allsight_<site>_block`, a `block`), matching only the site's hosts and placed first. They are compiled from entries (crawler × scope × effect; the most specific scope decides a path) by `cloudflare/crawler-rules.ts`. AllSight never edits Cloudflare's own "AI Crawl Control" rule or a client's rule: Cloudflare doesn't reflect direct edits of that rule in its AI Crawl Control page. It reads them to say what blocks a crawler (a rule naming its user agent or its verified-bot category, the "Block AI bots" setting), and lists them as conflicts.
- **Opt in, and the permission.** Nothing is written until an owner or admin turns allow / block on for the connection, and the pasted token needs **Zone → Zone WAF → Edit** for the zone (edit the existing token in Cloudflare and add it: the token's value doesn't change). AllSight checks it with a dry run (`POST …/rules?dry_run=true`), which saves nothing.
- **The flow** (`03` §3.6): preview reads the zone now and shows the rules before → after, conflicts, the plan's rule quota and what it means, and writes nothing; apply records the intent with the before-config (one change in flight per site), calls Cloudflare outside any transaction, reads the rules back, then in one transaction records the after-config, the rule ids, a decision (`source integration_action`, category "AI crawler permissions at the edge"), an audit row (`ops.audit_log`, append-only) and an `actions.verify` job. A provider failure undoes whatever half went through. `actions.verify` reads the rule back and looks in Cloudflare's data for the crawler's first request with the new answer (403 for a block, 2xx / 3xx for an allow): *verified*; it looks again every 6 hours for 72 hours, then leaves a note. `actions.reconcile` (every 10 minutes) completes an action left in *applying* whose change is in the zone (marked repaired) or fails it. Undo previews and applies the reverse of one action and records a second decision; the first becomes *reverted*.
- **Edited in Cloudflare.** When AllSight's rules no longer compile from its record, the site is *changed outside*: AllSight changes nothing until the rule is back (or removed) and the rules are read again.
- **What the screens read**: `core.cloudflare_rules`, the zone's rules as last read (on every preview, apply, verify, "Read the rules again", and daily by `actions.sync`), never Cloudflare in the request. The same read feeds AI Readiness's Cloudflare check: a crawler robots.txt allows but the zone's rules block fails it.
- **Testing**: everything runs on recorded Rulesets API answers in an in-memory zone (`testing/cloudflare-rules.ts`). `npm run actions:smoke -w server` uses `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ZONE_ID`: read-only by default (the rules, the bot settings, the dry-run permission check, Cloudflare validating AllSight's expressions); `-- --write` adds one block rule on a throwaway path, rewrites it and deletes it, pausing so you can see whether Cloudflare's AI Crawl Control page shows it (S14).

## AI Readiness: AllSight's own site fetch

The Readiness report (`/[org]/[site]/readiness`, D21) says whether a site's AI-facing configuration is right, and page structure scores say how chosen pages are built. Both come from **AllSight's own fetcher** (`server/src/sitefetch/`), which says who it is (`Mozilla/5.0 (compatible; AllSightBot/1.0; +<BETTER_AUTH_URL>/docs/bot)`, the page `app/docs/bot/` explains it), never impersonates an AI crawler (what crawlers get is from the logs), and asks one host one thing at a time, `SITE_FETCH_INTERVAL_MS` apart (BD sites drop bursts). Every hop of every request goes to public addresses only (`siteFetch()`, `src/providers.ts` → `src/outbound.ts`).

- **The job** (`sitefetch.site`, `sitefetch/run.ts`): robots.txt on each host with its own pages (conditional on the last ETag), llms.txt and up to 5 of its links, the sitemaps robots.txt names (else `/sitemap.xml`, `/sitemap_index.xml`, and on BD `/filedata/cache/xml-sitemaps/sitemap.xml`) with 5 URLs sampled for the day, the home page, and each watched page as the server sends it and rendered. About 20 requests a site. A site fetched in the last 20 hours isn't fetched again unless asked ("Check now", refused within 5 minutes of the last run); the derived rows are always rebuilt, so the job is idempotent. The daily run (`sitefetch.sync`) is skipped where `BETTER_AUTH_URL` is local, so a developer's worker never fetches the real sites `seed:local` names with a user agent linking to `localhost`.
- **robots.txt** (`robots@1`, RFC 9309): groups, longest match with Allow on ties, percent-encoding, Sitemap / Crawl-delay / Content-Signal, and every line's problem with its number: typos, rules outside a group, a group with no rules, web-server configuration pasted in (the BD `.htaccess` trap), an HTML page served as robots.txt. Versions (`robots_snapshots@1`) are runs of fetches with the same answer (a file by its SHA-256, or none for 404 / 410); failed fetches don't make or end one. Each boundary after the first is a **detected change** (`core.detected_changes`, `ac_<uuid>`): on the Decisions review list, the rail and the sidebar badge, and logging it makes an `auto_detected` decision. The robots.txt in force decides each crawler's access on Crawlers, the Pages explorer (the blocked segment), the Page profile and the Overview's blocked platforms (`readiness/access.ts`).
- **The checks** (`readiness@1`, `readiness/checks.ts` for the words, `evaluate.ts`): robots.txt (answers, parses, no server config, AI search and user fetchers allowed, training crawlers as a choice, Sitemap line, Content Signals), llms.txt (optional: exists, format, links, whether AI crawlers asked for it), sitemaps (answers, valid, lastmod, sampled URLs), page-level controls (noindex, nosnippet, X-Robots-Tag), declared vs actual from the logs (refusals robots.txt allows, robots.txt itself refused, the redirect share, disallowed pages fetched) and Cloudflare (refusals at the edge, when connected). pass / warn / fail, `info` for choices and optional extras (never scored), `unknown` when AllSight can't tell (with BD's widget alone, LiteSpeed's 403s are invisible: connect the archive). Each failing or warning check offers "Log the fix as a decision".
- **Page structure scores** (`page_score@1`, `readiness/score.ts`): on up to 25 pages a site picks (`core.watched_pages`): readable without JavaScript (the raw HTML against the rendered page), schema.org present, valid and complete for the page's type, headings, title, description, canonical, a visible date (for dated pages), brand and contact details against the home page. Weights add up to 100; a warn earns half; checks that don't apply are left out. Measured, and never a prediction of citations.
- **The renderer** (`sitefetch/render.ts`): a headless Chrome in its own container (`chromedp/headless-shell`, `RENDERER_URL`) driven over the DevTools protocol with Node's WebSocket, so no npm dependency. Each page gets a fresh browser context; every request it makes is checked for a public address, images, fonts, media and stylesheets are refused, WebSockets blocked, 150 requests at most, one page at a time. The image is ~157 MB compressed (537 MB on disk); a rendered page uses 60–250 MB. In the Docker deploy it is opt-in: `COMPOSE_PROFILES=renderer` and `RENDERER_URL=http://renderer:9222` in `.env`. Without it, "readable without JavaScript" reads the raw HTML and says so. `render.test.ts` runs against a real one only when `RENDERER_URL` is set (`docker run --rm -d -p 127.0.0.1:9222:9222 --memory 768m chromedp/headless-shell:156.0.8078.36`).

## Traffic and Google Analytics 4

Traffic (`/[org]/[site]/traffic`, 04 C13) answers "how many people do AI platforms send, where do they land, do they convert?" from every source the site has, each on its own (contract C5, `server/src/api/traffic-sources.ts`):

- **Server logs** (measured): the collector's and the cPanel archive's AI-referred requests (`facts.log_requests`, kind `ai_referral`), counted as **landings**: a request whose Referer or `utm_source` names an AI platform is the first page of a visit an AI assistant sent. No share (human visits are never kept), no key events.
- **The tracking tag** (measured, W5-H): AI-referred **visits** and the key events marked on the site, read through its seam (`server/src/tag/traffic.ts`, its own rollups `rollup.tag_page_day` and `rollup.tag_event_day`); no share yet.
- **GA4** (reported): AI-referred **sessions** (GA4's own "AI Assistant" default channel, or a session source on AllSight's referrer list, which also catches ChatGPT's `utm_source=chatgpt.com` and history before the channel; each session counted once), all sessions (the share's denominator) and key events, per GA4 date in the **property's timezone**.

Logs and GA4 land in `rollup.referral_page_day` (and GA4 also in `rollup.traffic_total_day` and `rollup.referral_event_day`) under their `source`; each source has a reader over its rollups in `TRAFFIC_SOURCES`. Each site has one **primary** traffic source: the one someone picked (Traffic → "Make primary", `core.site_primary_sources`), else the first measured source holding a day (the tag, then the logs), else GA4. The primary draws Traffic's chart and landing pages, the Overview's Referred, the Page profile's visitors and the portfolio's Referred column (`api/query.ts` reads traffic metrics from it); the other sources' numbers sit beside it, never added. When another source's history starts earlier, its total is drawn beside the primary's lines up to a week past the primary's first day (C13 handover). A new source is one entry in `TRAFFIC_SOURCES` (its unit, method, metrics, status and reader) plus its coverage in `rollup.source_coverage_day` under its own source id.

**The GA4 connector** (`server/src/connections/ga4.ts`, `server/src/ga4/`): an owner or admin signs in with Google on Setup → Sources → Google Analytics 4 (`analytics.readonly`, read-only; PKCE; the state is single-use and bound to the user and site), picks the property, and the history is imported month by month (up to 26 months, from the property's creation). The refresh token is kept once per Google account and client (`core.google_grants`, encrypted in `vault.google_grant_secrets`; Google revokes the oldest beyond 100 per account), so connecting another property with the same account never asks for consent again. Every 3 hours `ga4.sync` reads the last 15 days again: GA4 revises recent days (key events for up to 12), a value changed after its day settled is flagged `restated`, and the last 14 days of key events are drawn as incomplete. Quotas: each answer says what is left of the property's hourly tokens (14,000 per hour for AllSight's whole Google Cloud project); below 300 the pull waits for the next hour, and a 429 is retried after Google's wait. `invalid_grant` marks the account and its connections `reauth_required` until someone connects again; disconnecting keeps the history, deletes the token, and revokes it at Google unless another client still uses the same Google account. Tests run on recorded-shape answers (`server/src/ga4/fixtures/`, `testing/ga4.ts`); `npm run ga4:smoke -w server` reads a connected property with the real API (skips without credentials; `--record=<dir>` keeps the answers).

### The Google Cloud OAuth client (once per AllSight server)

1. In [Google Cloud Console](https://console.cloud.google.com), create (or pick) a project, e.g. "AllSight".
2. **APIs & Services → Library**: enable **Google Analytics Data API** and **Google Analytics Admin API**.
3. **Google Auth Platform → Branding**: app name AllSight, a support email, the app domain `https://allsight.io` with its privacy policy and terms pages, the authorized domain `allsight.io`, a developer contact.
4. **Audience**: user type **External**; **publish the app** ("In production"). In "Testing", refresh tokens expire after 7 days and only listed test users can sign in.
5. **Data Access**: add the scopes `openid`, `.../auth/userinfo.email` and `.../auth/analytics.readonly`.
6. **Clients → Create client → Web application** ("AllSight web"): authorized JavaScript origin `https://allsight.io`; authorized redirect URI `https://allsight.io/api/oauth/google/callback` (it must match exactly; add `http://localhost:3050/api/oauth/google/callback` for local work).
7. Put the client ID and secret in the server's `.env` as `GOOGLE_OAUTH_CLIENT_ID` and `GOOGLE_OAUTH_CLIENT_SECRET`, and restart the app.
8. `analytics.readonly` is a sensitive scope: until Google verifies the app (Verification Center; a privacy policy that discloses the Google user data use under the Limited Use policy and a short demo video of the sign-in; about 3–5 business days), users see an "unverified app" screen ("Advanced → Go to AllSight") and at most 100 users can connect.

The callback route (`app/api/oauth/google/callback`) is the web app's, so the reverse proxy needs no change.

## The Explorer

`/[org]/[site]/explorer` (W3, uiux 05 §2.2): any metric by up to two dimensions over time, read in one snapshot from the rollups (and the readiness facts) by `/internal/explorer/query` (`server/src/api/explorer.ts`; the metrics, their tables and the dimension × source matrix are `explorer-metrics.ts`).

- **What it offers** is the server's catalog in each answer: a breakdown or filter appears only where every chosen metric's source records it; a filter one metric can't apply is ignored for it and named (`unsupportedFilters`); a breakdown it can't use is a 400. Crawler metrics read one crawler source, the site's primary or the one picked, never both added up (C5). A competitor's mention rate is always per brand.
- **Series**: the top N per metric (7, up to 12) are charted and the rest fold into "All others", recomputed from their rows (distinct counts, rates and the score are never summed); up to 100 series per metric go to the table. Rates are k of n with Wilson per point and a prompt-cluster bootstrap for the range; readiness checks and page scores are states (a week shows its last checked day).
- **The chart** is the ECharts 6 engine behind the chart wrapper (`components/charts/echarts-chart.tsx`, loaded on demand by `dense-chart.tsx`; D14): stacked panels on one time axis, or one indexed panel, or small multiples; drag or − / + to zoom (the range goes into the URL), a click opens the point menu (the rows behind it, Which pages?, zoom, Log a change).
- **The rows behind a point** (`/internal/explorer/rows`): crawler hits (logs from the origin the rollup read; Cloudflare's hourly rows), runs, citations, mentions, AI referrals, a day's checks or scores; keyset-paged, totals exact to 100,000, never an IP.
- **State** is the URL: the control bar's range, compare, grain and filters, plus the Explorer's own params (`lib/explorer-state.ts`). **Saved views** (`core.saved_views`, `/internal/explorer/views/*`) keep that query string, private or shared with everyone who can see the site; owners, admins and specialists save them.

## Smoke run

`npm run smoke -w server` runs the walking skeleton end to end through the real endpoints and queue: an organization and a site, Cloudflare connected and its 31 days backfilled, the brand set up, one prompt run, one decision logged, then everything the Site Overview reads, printed. It fails if any step does, and deletes what it made unless you add `-- --keep`.

- With `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ZONE_ID` in `.env`, the Cloudflare half is real (read-only; the site's host is the zone's name).
- With `OPENAI_API_KEY`, the prompt run is real (about two cents).
- Without them, each half runs on recorded fixtures, and it still has to pass.

## MCP server (AI assistants)

AI assistants that speak MCP (claude.ai, Claude Desktop, ChatGPT, Claude Code, Cursor, …) can use AllSight through the server's `/mcp` endpoint (D24, `server/src/mcp/`): Streamable HTTP, MCP 2026-07-28, and the 2025 `initialize` handshake for older clients, served without sessions. An assistant connects by OAuth (the person signs in to AllSight and approves it) or with a personal access token. Either stands for its user, so the assistant sees exactly what that user sees in the app: every tool reads through the same functions and tenant checks as the web app.

Tools, read-only unless noted: `list_sites`, `get_site_overview` (the discovery path: crawled → mentioned and cited → referred, plus what needs attention and what changed), `get_crawler_activity`, `get_page_profile`, `list_pages` (segments such as `crawled_not_cited`, `refused`, `client_errors`), `get_prompt_results`, `get_answer`, `list_decisions`, `get_decision`, `get_readiness` (the AI Readiness checks, each AI crawler's access under robots.txt, the scored pages), and `log_decision`, the one write (left out for read-only tokens, refused for viewers). Every number comes with its provenance class; sampled rates as k of n runs with a 95% interval; prompt runs are labelled "via API"; a number AllSight doesn't have is `available: false` with the reason, never a zero; evidence labels are the decision page's, word for word, and nothing says a decision caused a change. An argument a tool doesn't take (a filter it can't apply) is refused by name, not ignored.

**Tokens.** `allsight_pat_` and 43 characters, shown once; the server keeps only its SHA-256, in `access.tokens`, which only the server's role can read. Up to 25 live tokens per user, an optional expiry (1–366 days), and `readOnly` tokens that can't log decisions. Each token may make 120 requests a minute. Users make, list and revoke theirs on the account page (`/account`, from the account menu), which also shows the `/mcp` URL and the setup below with the new token filled in. On the server's host, without the app (your user id: `npm run db:psql`, then `select id from auth."user" where email = 'you@example.com';`):

```sh
curl -s http://127.0.0.1:4050/internal/access-tokens/create \
  -H "x-internal-token: $SERVER_INTERNAL_TOKEN" -H "content-type: application/json" \
  -d '{"userId": "<your user id>", "name": "Claude Desktop", "readOnly": true}'
```

`/internal/access-tokens/list { userId }` lists them (never the token itself) and `/internal/access-tokens/revoke { userId, tokenId }` revokes one.

**The URL** is `https://<the AllSight domain>/mcp` (locally `http://127.0.0.1:<SERVER_PORT>/mcp`). The server isn't public, so the reverse proxy forwards that one path to it and nothing else (`/internal` stays private). Caddy:

```caddy
allsight.example.com {
	handle /mcp {
		reverse_proxy 127.0.0.1:4050
	}
	reverse_proxy 127.0.0.1:3050
}
```

In the Docker deploy (`deploy/compose.yml`) the server is published on `127.0.0.1:${SERVER_BIND_PORT:-3462}`; point `handle /mcp` there (the combined Caddy block is under Deploying to a server). A browser request from any origin other than the web app's (`BETTER_AUTH_URL`) is refused.

**Claude Code** (`--scope user` adds it to every project):

```sh
claude mcp add --transport http allsight https://allsight.example.com/mcp \
  --header "Authorization: Bearer allsight_pat_…"
```

In a project's `.mcp.json`, `"headers": { "Authorization": "Bearer ${ALLSIGHT_TOKEN}" }` reads the token from the environment instead.

**Cursor** (`~/.cursor/mcp.json`, or `.cursor/mcp.json` in a project):

```json
{
  "mcpServers": {
    "allsight": {
      "url": "https://allsight.example.com/mcp",
      "headers": { "Authorization": "Bearer ${env:ALLSIGHT_TOKEN}" }
    }
  }
}
```

**Claude Desktop**: its connectors only do OAuth, so bridge through `mcp-remote` in `claude_desktop_config.json` (Settings → Developer → Edit Config). Write `Authorization:` without a space after the colon (Claude Desktop on Windows doesn't escape spaces in `args`):

```json
{
  "mcpServers": {
    "allsight": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://allsight.example.com/mcp", "--header", "Authorization:${ALLSIGHT_AUTH}"],
      "env": { "ALLSIGHT_AUTH": "Bearer allsight_pat_…" }
    }
  }
}
```

**OAuth (claude.ai, Claude Desktop, ChatGPT).** Add the `/mcp` URL as a custom connector: in Claude, Settings → Connectors → Add custom connector; in ChatGPT, Settings → Apps & Connectors → Create (developer mode), authentication OAuth. The assistant registers itself, sends the person to AllSight's consent screen (`/oauth/authorize`: sign in, see the app's name and where it will return to, allow, optionally read-only), and gets a token. Claude Code does the same with `claude mcp add --transport http allsight https://allsight.example.com/mcp` and no header (then `/mcp` in Claude Code to sign in). The account page lists connected apps; disconnecting one stops its tokens at once.

How it works (`server/src/mcp/oauth.ts`, MCP's authorization spec): `/mcp`'s 401 names its protected resource metadata (RFC 9728), which names the web app's origin (`BETTER_AUTH_URL`) as the authorization server (RFC 8414, also served as `openid-configuration`). Apps register by dynamic client registration (RFC 7591; public clients, or confidential ones with a secret). Codes need PKCE S256, last 5 minutes and work once; the `resource` parameter must be `/mcp`. Access tokens (`allsight_oat_…`) last an hour; refresh tokens (`allsight_ort_…`) 90 days and rotate on every use. A code or refresh token used twice revokes the app's access (a retry within a minute is only refused). Only SHA-256 hashes are stored, in `access.oauth_*`, which only the server's role can read. The web app forwards `/oauth/token`, `/oauth/register`, `/oauth/revoke` and `/.well-known/oauth-*` to the server's `/internal/oauth/*`, so the reverse proxy needs nothing beyond `/mcp`. OAuth apps share the per-token rate limit (per connected app).

## Superset workspaces

`.superset/` sets up each [Superset](https://superset.sh) workspace so several can run side by side. It needs the main checkout's `.env`, and Docker running.

- **Setup**, when a workspace is created: copies `.env` from the main checkout, gives the workspace its own ports (web 3100+n, server 4100+n, Postgres 5440+n, shared with the other projects' registry in `~/.superset/port-registry/`) and, if the main `.env` has none, its own `SERVER_INTERNAL_TOKEN` and server database role password; installs dependencies, starts the workspace's own Postgres, runs the migrations, creates the server role and writes the vault's key file if missing. Its database starts empty. On the main checkout it does the same, keeping the main ports. Safe to run again: it is also the one-time step for a workspace made before the server role (Database).
- **Run** (the Run button): starts that Postgres if it isn't running, then the server, the worker, the collector and `next dev` together on the workspace's ports (the collector on `SERVER_PORT` + 500 unless `COLLECTOR_PORT` is set). Stopping it stops all four.
- **Teardown**, when the workspace is deleted: stops its dev servers, deletes its Postgres container and data, and frees its ports.

The workspace's ports are in its `.env` (`PORT`, `SERVER_PORT`, `POSTGRES_PORT`).

## Deploying to a server

`deploy/` runs AllSight in Docker: Postgres plus one app container (the web app, the server, the worker and the collector, started by `deploy/start.sh`, which first applies pending migrations, creates or updates the server's database role (`npm run roles -w server`) and creates the credentials key if it is missing (`npm run keygen -w server`)). Postgres has no published port; the web app is published on `127.0.0.1:${WEB_BIND_PORT:-3460}` and the collector on `127.0.0.1:${COLLECTOR_BIND_PORT:-3461}` for the host's reverse proxy. The host needs only Docker, not Node.

1. Copy the repo to the server (e.g. `/root/serve/allsight`), then `cp .env.example .env` and set fresh passwords (including `DB_SERVER_PASSWORD`), `BETTER_AUTH_SECRET`, `SERVER_INTERNAL_TOKEN`, and `BETTER_AUTH_URL` to the https address. `AUTH_DISABLE_SIGNUP=1` closes sign-up once the accounts you need exist.
2. `docker compose -f deploy/compose.yml --env-file .env up -d --build`
3. Point the reverse proxy at it: `/v1/events` and `/v1/tag*` to the collector, `/mcp` to the server, everything else to the web app. Caddy:

   ```caddy
   allsight.example.com {
   	# The public ingest endpoint (server/src/collector.ts): client sites POST AI-crawler events here.
   	handle /v1/events {
   		request_body {
   			max_size 64KB
   		}
   		reverse_proxy 127.0.0.1:3461
   	}
   	# The tracking tag (server/src/tag/): its script and its events, from visitors' browsers.
   	handle /v1/tag* {
   		request_body {
   			max_size 16KB
   		}
   		reverse_proxy 127.0.0.1:3461
   	}
   	# The MCP server (server/src/mcp/): only this path of the server is public.
   	handle /mcp {
   		reverse_proxy 127.0.0.1:3462
   	}
   	handle {
   		reverse_proxy 127.0.0.1:3460
   	}
   }
   ```

   Caddy sets `X-Forwarded-For` to the client's address, which the collector's per-IP limit reads (`COLLECTOR_PROXY_HOPS`, 1 in `deploy/compose.yml`). If Cloudflare proxies the host, add `trusted_proxies` for Cloudflare's ranges to Caddy's `servers` options and set `COLLECTOR_PROXY_HOPS=2`, or every site shares a few Cloudflare addresses' limits. Sites then send to `https://allsight.example.com/v1/events`.

The credentials key lives on the host in `${KEK_DIR:-/etc/allsight}` (mounted into the container), outside `.env` and the checkout: back it up separately from the database, because without it stored credentials can't be decrypted. Blobs (stored AI answers) are in the `blobs` volume.

The headless browser for page structure scores is opt-in: `COMPOSE_PROFILES=renderer` and `RENDERER_URL=http://renderer:9222` in `.env` start the `renderer` service (AI Readiness, above) with step 2.

To update: copy the new code over and run step 2 again. Logs: `docker compose -f deploy/compose.yml --env-file .env logs -f app`.

Without Docker for the app (Postgres still in Docker):

1. Install Docker and Node 22.18+ (24 LTS recommended).
2. Clone the repo, `cp .env.example .env`, and set fresh passwords, a fresh `BETTER_AUTH_SECRET` and `SERVER_INTERNAL_TOKEN`. Set `BETTER_AUTH_URL` to the https address. Keep `POSTGRES_BIND_ADDRESS=127.0.0.1`: Docker's published ports skip the firewall.
3. `npm ci`, then `npm run db:up`, `npm run db:migrate` and `npm run roles -w server`.
4. Make the credentials key file outside the checkout, readable only by the user the server runs as: set `CREDENTIALS_KEK_FILE=/etc/gatekeeper/credentials.kek` (for example), then `npm run keygen -w server` as that user. Back it up separately from the database and from `.env`. Set `BLOB_DIR` to a directory on a persistent disk (R2 comes later).
5. `npm run build`.
6. Keep `npm run start` (web, on 127.0.0.1:`PORT`), `npm run server:start` (server), `npm run worker:start -w server` (worker) and `npm run collector:start -w server` (collector) running with systemd or pm2. Put Caddy in front of both, as above: `/v1/events` to the collector's port, the rest to `reverse_proxy 127.0.0.1:3050`.

## Scripts

| Script                               | Does                                                       |
| ------------------------------------ | ---------------------------------------------------------- |
| `dev` / `build` / `start`            | Next.js (`npm run dev -- --port <PORT>`)                   |
| `server:dev` / `server:start`        | The server (`dev` restarts on file changes)                |
| `worker:dev -w server` / `worker:start -w server` | The worker (`dev` restarts on file changes)   |
| `collector:dev -w server` / `collector:start -w server` | The collector, the public ingest endpoint (`dev` restarts on file changes) |
| `ingest:smoke -w server`             | The collector and the cPanel archive end to end (Server-side logs) |
| `actions:smoke -w server`            | Allow / block against the real Cloudflare API: read-only unless `-- --write` (Cloudflare actions) |
| `roles -w server`                    | Create or update the server's database role from `.env`    |
| `keygen -w server`                   | Write the credentials key file if missing                  |
| `smoke -w server`                    | The walking skeleton end to end (Smoke run)                |
| `ga4:smoke -w server`                | Read a connected GA4 property with the real API (Traffic and Google Analytics 4); skips without credentials |
| `seed:local -w server -- --email <you>` | The organization `example-agency` with nine made-up sites and a few collector events, for that account (Local setup) |
| `ref:sql -w server`                  | Print the `ref` seed rows from the TypeScript registries   |
| `db:up` / `db:down` / `db:logs`      | Start, stop, follow Postgres                               |
| `db:psql`                            | psql as the owner, inside the container                    |
| `db:backup`                          | `pg_dump` to `db/backups/` (git-ignored)                   |
| `db:migrate` / `db:migrate:status`   | Apply pending migrations / list applied and pending        |
| `db:migrate:new -- <name>`           | New empty, timestamped migration file                      |
| `lint` / `typecheck` / `check`       | ESLint, TypeScript (web and server), both                  |
| `test` / `test:web`                  | All tests (`lib/` and `server/`; the server's need Postgres) / only `lib/` (fixtures, form rules, and `lib/data` against a stand-in server) |
| `test:bd`                            | The BD collector widget's tests (`collectors/bd/`; needs `php`, Docker for the LiteSpeed check) |
| `test -w server`                     | Server tests: the analyzers, the vault, the RLS leak suite, the pipeline end to end on fixtures, the collector (contract, limits, a 1,000-request burst) and the archive pull, the lib/data contract check, the MCP server (tokens, OAuth, both protocol eras, every tool, cross-tenant), and AI Readiness on a fake site (the readers, the fetch job, versions and detected changes, every check, page scores) (needs Postgres up and migrated) |
