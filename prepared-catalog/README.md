# Plot Twist — prepared catalog rebuild (staging)

This is a work-in-progress replacement for delivering raw catalog-search results directly to the swipe UI. It is **not** the deployed live feed yet.

## Completed

- Researched 50 fiction/nonfiction candidates using publisher, library, author and substantive review sources.
- Selected 35 evidence-supported entries for this initial prepared snapshot; 15 remain held/unapproved. Content checks are source-based, not full-book guarantees.
- Each ready record has an original synopsis, a specific discovery hook, original-publication year, source citations, disclosed content notes and explicit format evidence/assessment.
- Built a prepared SQLite database and JSON projection. The read-only API filters and pages these ready entries without querying an external catalog during a swipe.
- Added a browser queue adapter with bounded fetch/body handling, snapshot fallback, duplicate/alias handling, client-side seen-state filtering and no behavior-based ranking.
- The swipe interface is integrated with the prepared API and approved local snapshot for staging. It preserves existing saved/seen/filter state and URL-backed filters, shows actual synopses/hooks/citations/content notes, and visibly qualifies self-contained assessments.
- Twenty-nine backend/queue/rendered-UI/Worker-adapter tests pass, including 390px and 1280px layouts. The actual prepared snapshot was checked across 315 category/format/date/era combinations; the Worker adapter matches the existing SQLite path across 45 actual filter combinations. The built public interface and default browser fetch were separately smoke-tested against the real local prepared API.

## Format semantics

`format` remains `unknown` unless an explicit designation/sequence is supported. Separately cited `format_assessment` records can establish a self-contained read. A future interface must label these as **self-contained (editorial assessment)**, not misrepresent them as publisher-confirmed standalone metadata. The standalone/self-contained query accepts that qualified assessment; an absent series field alone never qualifies.

## Remaining before this can replace the live app

1. Establish access to the selected free hosting route and verify deployment suitability. No hosting upgrade or spending is authorized. The Cloudflare Workers/D1 adapter is staged but no account/database binding or deployment has been configured.
2. Deploy and test the prepared API/database against the actual hosting runtime. Local tests used Node 26; the deployment target is Node 24 with built-in SQLite and needs a real platform build test.
3. Implement and configure the production ingestion/review/replenishment path. It must be triggered by low ready inventory, not a daily customer quota. This is **not implemented**: API responses explicitly say `replenishment.configured: false`.
4. Verify the staged UI/API integration on the actual hosting runtime. The local build copies UI files into public/ and regenerates the approved snapshot.
5. Test real deployed filter coverage, source failure, exhausted inventories and the unfinished low-buffer replenishment path before promoting.

The 35-book snapshot is groundwork, **not** an allegedly infinite feed or a substitute for the unfinished replenishment system. No raw/unapproved results are silently used to fill gaps.

## Free-host adapter (not deployed)

`worker/index.mjs` implements the prepared API using a D1 binding. Its schema is namespaced and the repeatable seed does not drop user tables. `wrangler.jsonc` keeps to default Workers Free behavior and static assets, without paid-product configuration; it intentionally has no fabricated database/account ID. After legitimate free-account access, provision or verify the database, add its actual `CATALOG_DB` binding, and verify the real deployment/runtime before promotion. Do not enable any paid plan or overage option. Free service quotas are provider limits, not a promise of unlimited infrastructure.

The build generates `worker/seed.sql` from the same approved records. No remote resources or credentials are created by the local build. Automatic ingestion remains unconfigured on this adapter too.

## Build and run

```sh
npm run build
npm test
npm start
```

The build compiles `data/source-index.json` and `data/pages/*.json` into `data/catalog.sqlite`, copies the staged UI runtime into public/, and regenerates the approved snapshot. The database contains public book information only, not saved books, filters, credentials or user telemetry. Browser tests require Playwright Chromium (`npx playwright install chromium`); the production app has no browser-automation dependency.

API endpoints:

- `GET /api/feed?category=both&format=all&decade=all&era=all&limit=12&cursor=0`
- `GET /api/coverage`
- `GET /api/health` on the standalone Node server

A version mismatch returns 409 so the client can restart pagination while keeping its own seen/saved state. Unknown or incompatible filters produce explicit responses, not endless loading. The ready inventory is finite and its count is reported accurately.

## Research and approval workflow

Full source responses, holds, adjudications and user-specific review notes remain in the local research workspace, not the public ready projection. `scripts/compile_catalog.py` requires explicit approved IDs; arbitrary search results cannot promote themselves. All existing raw-source fallback behavior is intentionally absent from this staging service.
