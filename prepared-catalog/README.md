# Plot Twist — prepared catalog rebuild (staging)

This is a work-in-progress replacement for delivering raw catalog-search results directly to the swipe UI. It is **not** the deployed live feed yet.

## Completed

- Researched 50 fiction/nonfiction candidates using publisher, library, author and substantive review sources.
- Selected 35 evidence-supported entries for this initial prepared snapshot; 15 remain held/unapproved. Content checks are source-based, not full-book guarantees.
- Each ready record has an original synopsis, a specific discovery hook, original-publication year, source citations, disclosed content notes and explicit format evidence/assessment.
- Built a prepared SQLite database and JSON projection. The read-only API filters and pages these ready entries without querying an external catalog during a swipe.
- Added a browser queue adapter with bounded fetch/body handling, snapshot fallback, duplicate/alias handling, client-side seen-state filtering and no behavior-based ranking.
- The swipe interface is integrated with the prepared API and approved local snapshot for staging. It preserves existing saved/seen/filter state and URL-backed filters, shows actual synopses/hooks/citations/content notes, and visibly qualifies self-contained assessments.
- All 234 current local regression tests pass, including 390px and 1280px layouts. The actual prepared snapshot was checked across 315 category/format/date/era combinations; the Worker adapter matches the existing SQLite path across 45 actual filter combinations. The built public interface and default browser fetch were separately smoke-tested against the real local prepared API.

## Format semantics

`format` remains `unknown` unless an explicit designation/sequence is supported. Separately cited `format_assessment` records can establish a self-contained read. A future interface must label these as **self-contained (editorial assessment)**, not misrepresent them as publisher-confirmed standalone metadata. The standalone/self-contained query accepts that qualified assessment; an absent series field alone never qualifies.

## Remaining before this can replace the live app

1. Existing-account access and Workers Free $0 status are verified. A D1 database and authenticated AI binding have been provisioned. Public routing is deliberately disabled after real refill tests failed; no paid upgrade or spending is authorized.
2. Deploy and test the Worker/D1 API against the actual free hosting runtime. Local tests use Node 26 SQLite as a D1 adapter; that does not establish Worker CPU, source yield or deployment suitability.
3. Validate and enable the locally implemented on-demand ingestion/review/replenishment path. Supply is deliberately disabled until actual account Free eligibility and runtime bindings/limits are verified. Local tests use mocked inference/source responses, not a live producer. No finite snapshot is a replacement for the requested continuous supply.
4. Verify the staged UI/API integration on the actual hosting runtime. The local build copies UI files into public/ and regenerates the approved snapshot.
5. Test real deployed filter coverage, source failure, exhausted inventories and the unfinished low-buffer replenishment path before promoting.

The 35-book snapshot is groundwork, **not** an allegedly infinite feed or a substitute for the unfinished replenishment system. No raw/unapproved results are silently used to fill gaps.

## Free-host adapter (provisioned; public routing disabled)

`worker/index.mjs` implements the prepared API using a D1 binding. Its schema is namespaced and the repeatable seed does not drop user tables. `wrangler.jsonc` keeps to default Workers Free behavior and static assets, without paid-product configuration; the actual authorized account and `CATALOG_DB` IDs are now configured. Verify real refill quality, throughput and runtime suitability before re-enabling the public route. Do not enable any paid plan or overage option. Free service quotas are provider limits, not a promise of unlimited infrastructure.

The build generates `worker/seed.sql` from the same approved records. No remote resources or credentials are created by the local build. Automatic ingestion is implemented locally but remains disabled pending real quality/yield on this adapter.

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

## Actual runtime results — promotion blocked

All 234 local regression tests pass. These include mocked supply, SQLite-backed D1 transactions, client/Worker integration, literal evidence transport, and observed-failure guards. **That does not establish successful real replenishment.** Real source/model trials have added zero approved books beyond the original 35. Unsupported author participation, invented content notes, nonliteral witnesses, unsupported format inference, incomplete descriptions, ungrounded hooks, inference timeouts and missing edition reviews were held or failed rather than silently approved.

Existing-account CLI authorization and Workers Free $0 were verified. The namespaced D1 catalog was created and seeded non-destructively. A Worker was deployed for runtime checks, but its public workers.dev route is now disabled and SUPPLY_ENABLED=false. The existing GitHub Pages app/main branch was not changed. No paid plan, billing grant, credits, gateway or card was enabled. Do not describe this rebuild as live or supply the finite snapshot as the requested solution.

## Replenishment implementation (disabled pending real quality/yield)

The current candidate path uses actual public Open Library discovery metadata, followed by a narrowly constrained official per-work metadata API and an actual matching Publishers Weekly ISBN review. Work HTML requiring human verification is not fetched or bypassed. The historical test path tried up to four distinct ISBN editions; it is now blocked from real review fetching by the source-permission gate. An available URL does not establish automation rights. Unsafe, paywalled, injection-bearing or identity-conflicting sources still fail closed.

An append-only D1 job sequence rotates editorial lanes and advances public catalog pages beyond the first four; no saved/seen history is uploaded or used for ranking. Catalog requests are spaced within the single global leased job. Metadata never becomes a recommendation by itself. The source-review model uses immutable source/segment IDs, resolved server-side to exact fetched text before all existing evidence gates. IDs prove literal provenance, not semantic entailment.

The intentionally pinned model is now `@cf/meta/llama-3.3-70b-instruct-fp8-fast`, verified in the active model catalog, its official model page and JSON-mode documentation, and the Free-allocation pricing list. This was a deliberate static migration after real 24B trials failed latency/fidelity, not an automatic fallback. Ordinary messages calls are documented. Structured decoding corrupted field values in real trials, so the current experiment uses ordinary chat and strict post-parse validation. Unsupported regex-pattern schema features were detected in a private trial and removed. All resulting text still has to satisfy the independent validator. Actual quality/yield remains insufficient; do not enable it merely because its API is callable.

The global lease, bounded job/polling, alias reservations and stable append-only ordinals remain. First volumes are prioritized within a new batch without moving existing cursors. The generated seed includes additive supply tables and approved identity aliases. Source failures, held candidates, quota and timeout remain explicit; provider limits are real and are not an app-imposed daily refill schedule. Accepted remote inference may outlive a bounded local wait.

Before promotion, demonstrate multiple genuinely suitable, distinct new records from advancing discovery pages, verify their synopsis/hook/notes against the actual sources, test persistence/feed delivery and Free CPU/latency/usage, then verify live browser state preservation. A single mocked pass or a valid JSON response is not sufficient.

## Latest continuation: data-source access is now the next gate

The retry dead end is fixed in the rebuild: explicit fresh demand can retry the same end cursor after provider cooldown, with no automatic retry timer, reset of filters, seen/saved upload or behavior learning. The configured empty state offers Find more books. Durable discovery sequences are now per normalized explicit filter tuple, not a global job counter that could skip directly to a sparse filter's later pages. Canonical work identities prevent accepted editions/title/author variants from returning as new cards. All of these changes have regression coverage.

A two-stage experimental reviewer separates source-described fit and exact evidence selection from prose writing. It uses ordinary documented chat and strict parsing after real constrained-decoder trials corrupted field values. Writer sentence fields are joined with punctuation only, never invented facts or padding. Book-prefixed IDs prevent literal cross-candidate witness substitution; the unchanged downstream fact/preference/copying gates still decide whether a record is ready. No real new ready book has yet been demonstrated, and the protocol is disabled from public service.

A read-only source audit found the review site's automated-extraction/AI-use restriction and login-gated category/archive containers. No further automated requests to it are authorized. The producer now defaults to permitting only the narrow, documented public library metadata API; review-source prose fails the permission gate BEFORE fetching. Tests that use invented fixtures explicitly supply a test-only permission predicate; that does not establish rights to real data. Existing source links are citations, not permission to automate them.

Alternative checks: a Wikipedia API search selected an author biography, not the requested book, and further API/official terms requests returned automated-request blocks. No retries or alternate routes were used. A public Google Books API request returned quota zero without an application credential; its official docs require identifying the application. Existing-account/saved-key checks found no relevant saved Google login/API key. A browser is left at Google sign-in so the user can authorize read-only inspection of legitimate project/API access. No Google account, project, key, permission, terms, billing or quota changes have been made. Suitability and free entitlement still need verification; do not infer that Google Books is configured or claim it provides unbounded resources.

Public routing remains disabled; no finite interim is being offered. No paid services or spending were enabled. The original GitHub main/app is unchanged. Private research and raw model/source results must not be uploaded with this source branch.
