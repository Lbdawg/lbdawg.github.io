# Plot Twist

A swipe-first book-discovery app. The catalog is queried on demand from Open Library directly in the browser. There is no daily quota, timed refill, engagement-based scoring, or automatic recycling of the starter shelf. Network outages and the catalog service’s rate limits can temporarily delay loading.

## Controls
Swipe left to pass, right to save; keyboard arrows and buttons also work. Both/Fiction/Nonfiction, decade, era, and format controls are optional. Known series entry points are prioritized; unknown series status is not guessed.

Saved titles and swiped-title identifiers are kept locally in the browser, not uploaded or used to learn preferences. They do not sync across devices. No analytics.

Screening uses incomplete catalog metadata, not full-book content verification. It cannot guarantee the absence of unwanted themes. Typographic covers are original placeholders, not publisher artwork.

## Hosting
Serve index.html over HTTPS. It uses the documented CORS-enabled Open Library Search API and requires no API secret, external scripts, build system, or paid backend. For GitHub Pages, deploy the main branch from the repository root.
