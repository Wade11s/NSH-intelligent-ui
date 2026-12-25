/**
 * Explicit https image host allowlist for the lab host (SPEC §4.2 rule 3).
 *
 * Passed to `<IntelligentAnswer allowedImageHosts={...} />` and mirrored in
 * `lab/nsh.json` `capabilities.network.hosts` so native NSH `Image` fetches
 * are granted too. Exact hosts only (no wildcard "*"). The list mirrors the
 * hosts `server/tools/image-search.ts` accepts (Wikimedia/Wikipedia File
 * pages convert to `Special:FilePath` and redirect to `upload.wikimedia.org`)
 * plus common https image CDNs.
 */
export const LAB_ALLOWED_IMAGE_HOSTS: readonly string[] = Object.freeze([
  "commons.wikimedia.org",
  "upload.wikimedia.org",
  "thumb.wikimedia.org",
  "en.wikipedia.org",
  "images.unsplash.com",
  "images.pexels.com",
  "i.imgur.com",
  "live.staticflickr.com",
  "pbs.twimg.com",
  "lh3.googleusercontent.com",
  "images.ctfassets.net",
]);
