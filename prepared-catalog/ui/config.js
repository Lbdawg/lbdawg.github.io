// Public endpoint only. Keep secrets on the server. Relative URLs are same-origin.
export const FEED_ENDPOINT = '/api/feed';
// Finite approved snapshot. The current local file is a testing copy; regenerate
// from the approved prepared catalog as part of the production build.
export const SNAPSHOT_URL = './catalog-snapshot.json';
