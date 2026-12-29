# Browser-local catalog experiment — not connected to the live app

This branch is a separate experiment, not a promotion of the source-reviewed rebuild. The existing app and its saved/seen/filter data have not been changed.

## What is demonstrated

- Direct public catalog discovery advances live query pages instead of drawing from a fixed approved-title shelf. No daily customer allowance, refill schedule, behavioral learning or hosted-inference request is part of this prototype.
- `client/catalog-stream.mjs` implements bounded, rate-respecting browser-compatible metadata requests, actual Work-key/title/author matching, explicit filters, local seen vetoes, edition/title identity deduplication, cancellation, cooldowns, and caller-managed cursor export/import.
- `client/local-catalog-policy.mjs` checks fixed explicit source-described exclusions with an injected local NLI scorer. Positive catalog clues are alternatives, not an AND checklist, and cannot override affirmative exclusion evidence.
- A headless Chromium WASM test ran the quantized encoder with one thread and `crossOriginIsolated=false`. Cold local asset loading took about 2.6 seconds and one short inference 228 ms. There were zero external/hosted-model requests in that portability test. This is not an iPhone/Safari performance certification.
- A separate low-volume live catalog test found one new catalog-described match beyond the 35-book baseline using local CPU checks and zero hosted-inference requests. The evidence contract is `catalog_screened`, NOT the existing source-reviewed `supported` contract. This does not establish sustained suitable-book yield.
- The source API returned cross-origin allowance for Search when Origin was supplied, and Work API cross-origin allowance was independently observed. Its documented default rate is one request per second, not a stated daily allocation. The prototype uses at least 1.25-second spacing and honors Retry-After. Rate limits, availability, missing metadata and finite eligible supply still exist.

## Material changes requiring acceptance before live integration

1. New entries contain an attributed literal catalog-description excerpt of at most 60 words, selected from a description of at least 90 words. They do not contain newly generated original synopses or fabricated discovery hooks.
2. Screening uses the complete available catalog description and subjects. It is not an independent review or a full-book read and may miss unreported content. Known explicit harm evidence and affirmative/possibly affirmative central-theme signals are withheld. NLI `neutral` is not treated as evidence of absence, nor as a calibrated probability that a theme occurs.
3. Model, tokenizer and runtime assets total about 120 MB uncompressed for the tested first load. Production caching, initial-download disclosure, target-device performance, browser compatibility and memory behavior still need integration/testing.

No presentation or screening downgrade has been silently wired into the user's app. The full original source-reviewed contract remains unverified; zero new entries have been added to that production catalog. The prototype's one catalog-only match must not be counted as independent content verification.

## Rights and access boundaries

Only documented public catalog APIs are used in the experiment. No professional-review source is fetched or laundered through descriptions: recognized attributed review prose is held. Publisher-attributed descriptions are not declared public domain or CC0. Attribution, bounded quotation and an API response do not constitute a blanket license grant. A lawful limited-quotation/reference basis and preservation of actual source credits must be addressed before publication; this experiment asserts no rights clearance.

The local NLI model's original model card specifies Apache-2.0. The conversion card expressly identifies it as ONNX weights of that upstream model. The conversion repository has no separate license tag. No model weights are bundled or rehosted by this branch. Upstream notices and conversion provenance must accompany any public integration.

- Original model: https://huggingface.co/cross-encoder/nli-deberta-v3-xsmall
- ONNX conversion: https://huggingface.co/Xenova/nli-deberta-v3-xsmall
- JavaScript runtime: @huggingface/transformers 3.8.1, with the self-contained browser bundle (not the external-module web bundle).

## Validation and remaining gates

Current combined local suite: **290/290 passed** (234 pre-existing tests plus 56 experimental stream/policy tests). No live app integration or production promotion follows from that count.


The existing source-reviewed tests remain, with additional mocked direct-stream/local-policy tests. Mocked traversal exercises new distinct works beyond page four; it is not a real-world acceptance-yield claim. Negative cases cover invalid/missing source data, mixed juvenile metadata, observer/assessor vetoes, explicit harms, source permission holds, malformed local scores, truncation, positive-clue veto precedence, and source-only privacy.

Before changing the live app: obtain acceptance of the presentation/screening changes, establish the appropriate content-use basis, wire the real local scorer into the client worker, verify multiple real advancing-source matches and negative controls, preserve existing library/filters across reload and migration, test supported target browsers/devices, and only then consider promotion. No new source login, paid plan, billing or public deployment is authorized or performed by this experiment.
