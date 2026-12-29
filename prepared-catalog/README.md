# Plot Twist — prepared catalog rebuild (staging)

This is a work-in-progress replacement for delivering raw catalog-search results directly to the swipe UI. It is **not** the deployed live feed yet.

## Completed

- Researched 50 fiction/nonfiction candidates using publisher, library, author and substantive review sources.
- Selected 35 evidence-supported entries for this initial prepared snapshot; 15 remain held/unapproved. Content checks are source-based, not full-book guarantees.
- Each ready record has an original synopsis, a specific discovery hook, original-publication year, source citations, disclosed content notes and explicit format evidence/assessment.
- Built a prepared SQLite database and JSON projection. The read-only API filters and pages these ready entries without querying an external catalog during a swipe.
- Added a browser queue adapter with bounded fetch/body handling, snapshot fallback, duplicate/alias handling, client-side seen-state filtering and no behavior-based ranking.
- The swipe interface is integrated with the prepared API and approved local snapshot for staging. It preserves existing saved/seen/filter state and URL-backed filters, shows actual synopses/hooks/citations/content notes, and visibly qualifies self-contained assessments.
- The backend/queue/rendered-UI/Worker-adapter regression tests pass, including 390px and 1280px layouts. The actual prepared snapshot was checked across 315 category/format/date/era combinations; the Worker adapter matches the existing SQLite path across 45 actual filter combinations. The built public interface and default browser fetch were separately smoke-tested against the real local prepared API.

## Format semantics

`format` remains `unknown` unless an explicit designation/sequence is supported. Separately cited `format_assessment` records can establish a self-contained read. A future interface must label these as **self-contained (editorial assessment)**, not misrepresent them as publisher-confirmed standalone metadata. The standalone/self-contained query accepts that qualified assessment; an absent series field alone never qualifies.

## Remaining before this can replace the live app

1. Establish access to the selected free hosting route and verify deployment suitability. No hosting upgrade or spending is authorized. The Cloudflare Workers/D1 adapter is staged but no account/database binding or deployment has been configured.
2. Deploy and test the Worker/D1 API against the actual free hosting runtime. Local tests use Node 26 SQLite as a D1 adapter; that does not establish Worker CPU, source yield or deployment suitability.
3. Validate and enable the locally implemented on-demand ingestion/review/replenishment path. Supply is deliberately disabled until actual account Free eligibility and runtime bindings/limits are verified. Local tests use mocked inference/source responses, not a live producer. No finite snapshot is a replacement for the requested continuous supply.
4. Verify the staged UI/API integration on the actual hosting runtime. The local build copies UI files into public/ and regenerates the approved snapshot.
5. Test real deployed filter coverage, source failure, exhausted inventories and the unfinished low-buffer replenishment path before promoting.

The 35-book snapshot is groundwork, **not** an allegedly infinite feed or a substitute for the unfinished replenishment system. No raw/unapproved results are silently used to fill gaps.

## Free-host adapter (not deployed)

`worker/index.mjs` implements the prepared API using a D1 binding. Its schema is namespaced and the repeatable seed does not drop user tables. `wrangler.jsonc` keeps to default Workers Free behavior and static assets, without paid-product configuration; it intentionally has no fabricated database/account ID. After legitimate free-account access, provision or verify the database, add its actual `CATALOG_DB` binding, and verify the real deployment/runtime before promotion. Do not enable any paid plan or overage option. Free service quotas are provider limits, not a promise of unlimited infrastructure.

The build generates `worker/seed.sql` from the same approved records. No remote resources or credentials are created by the local build. Automatic ingestion is implemented locally but remains unconfigured and disabled on this adapter.

## Build and run

```sh
npm run build
npm test
npm start
```

The build compiles `data/source-index.json` and `data/pages/*.json` into `data/catalog.sqlite`, copies the staged UI runtime into public/, and regenerates the approved snapshot. The database contains public book information only, not saved books, filters, credentials or user telemetry. Browser tests require Playwright Chromium (`npx playwright install chromium`); the production app has no browser-automation dependency.

API endpoints:

- `GET /api/feed?category=both&format=all&decade=all&era=all&limit=12&cursor=0`
- `POST /api/replenish` accepts only category/format/decade/era; no saved/seen history
- `GET /api/supply?jobId=...` reports persisted work status
- `GET /api/coverage`
- `GET /api/health` on the standalone Node server

A version mismatch returns 409 so the client can restart pagination while keeping its own seen/saved state. Unknown or incompatible filters produce explicit responses, not endless loading. The ready inventory is finite and its count is reported accurately.

## Research and approval workflow

Full source responses, holds, adjudications and user-specific review notes remain in the local research workspace, not the public ready projection. `scripts/compile_catalog.py` requires explicit approved IDs; arbitrary search results cannot promote themselves. All existing raw-source fallback behavior is intentionally absent from this staging service.

## On-demand replenishment (staging only; not live)

The Worker coordinates an atomic global lease in D1 and a bounded source-review job. The provider proposes at most three candidates, retrieves allowlisted public sources, then checks title/author, original year, preference/content evidence, substantive synopsis, specific hook and qualified format evidence. Unresolved candidates remain held; a proposed title alone is never ready. The pinned inference model is `@cf/mistralai/mistral-small-3.1-24b-instruct`; public documentation lists free-allowance eligibility, but this account's entitlement and actual production yield have not been tested. There is no paid fallback or model override.

The generated non-destructive seed includes additive supply tables and every approved book's normalized identities/aliases. Later accepted records append to stable ordinals and increment a separate supply revision, not the base version. First volumes are prioritized within each new batch; already-issued cursor positions never move. The client keeps cards usable during preparation, polls bounded jobs and resumes appended pages without uploading saved/seen history or learning from swipes. Quota, held, unavailable and timeout states remain explicit.

`SUPPLY_ENABLED` and `WORKERS_FREE_CONFIRMED` remain false. Do not turn them on based on documentation alone. Actual source coverage, inference quality, free-plan CPU/latency and throughput must be validated before promotion. Deadlines bound local waiting, not necessarily cancellation of accepted remote inference. Free-provider resource limits remain real; endless immediate suitable discoveries are not proven.
