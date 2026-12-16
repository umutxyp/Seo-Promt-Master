# 03 — UGC, Forums & Blogs

## Link `rel` attributes (the most important forum/UGC rule)

- ✅ **User-generated links** (comments, forum posts, profiles) → `rel="ugc"`.
- ✅ **Paid / advertising links** → `rel="sponsored"` (preferred over the old `nofollow`).
- ✅ `rel="nofollow"` → general fallback for links you don't vouch for.
- ✅ **Moderation reward:** you may drop `ugc` from links posted by consistently trusted, high-quality members.
- ⚠️ These `rel` values usually stop link-following, but the target can still be **crawled if discovered elsewhere** (sitemap, external link). `rel` ≠ access block.
- ⚠️ Common bug: an HTML sanitizer that **overwrites** `rel` to `noopener noreferrer` and strips `nofollow`/`ugc`. Make sanitizers **append** `ugc nofollow noopener noreferrer`.

## Pagination (forum threads, blog archives, listings)

- ✅ Each paginated page needs its **own URL** (`?page=n`) and its **own self-referential canonical**. ❌ Don't canonicalize every page back to page 1.
- ✅ Link pages with real crawlable `<a href="?page=n">`. Google **does not click buttons** or run "load more"/infinite-scroll-only interactions — content past page 1 becomes invisible.
- ⚠️ `rel="next"`/`rel="prev"` are **obsolete for Google** (other engines may still use them). Harmless to keep, but not required.
- ❌ Don't encode page numbers as URL fragments (`#page=2`) — fragments aren't crawled as distinct pages.

## Faceted navigation / filters (large forums, catalogs)

- ✅ `Disallow` filter/sort parameters in `robots.txt` when those combinations don't need indexing — infinite filtered URL space wastes crawl budget.
- ⚠️ For `nofollow` to prevent crawling a faceted URL, **every** anchor to it must carry `nofollow` — partial coverage is ineffective.
- ✅ `rel="canonical"` to the unfiltered version reduces crawl of non-canonical variants over time.
- ✅ Use standard `&` separators; return **404** for empty filter combinations (not a redirect).

## Thin & moderated content

- ✅ Internal **search-result** pages (`?q=`, `?search=`) should be `noindex` (thin/duplicate).
- ✅ Hidden/deleted/moderated threads should return a real **404** (or `noindex`), not a 200 soft-404.
- ✅ Forum threads have a dedicated schema type — `DiscussionForumPosting` (see `docs/08`).
- ✅ **Hold back posts from new users** until they earn reputation: `noindex` them at first, then allow indexing once the account is trusted. Google's abuse guide recommends exactly this kind of reputation system.
- ✅ **Pages made for sharing, not for Search** — share links, collaboration or utility pages — should carry `noindex`.

## UGC Fresh Data Program (large platforms only)

Google runs an application-only program that lets large UGC platforms send posts and engagement signals through a dedicated pipeline, "independent of the Google Indexing API and traditional organic crawling." It does not guarantee appearance in Search, and it is irrelevant to an ordinary forum or blog — mention it only for a platform that plausibly qualifies. Eligibility, all of it:

- ✅ UGC, social posts, forum threads or Q&A on **dedicated pages with stable URLs** (not profile or feed pages), a high volume of content and a significant user base.
- ✅ Public pages Googlebot can reach — **gated content is ineligible** — with a uniquely identifiable creator per item. Creator profile pages are required for social and creator platforms, **optional for forum and Q&A platforms** (Dec 2026).
- ✅ OAuth 2.0 API access and strictly valid JSON-LD (`SocialMediaPosting`, `DiscussionForumPosting`, `QAPage` with `upvoteCount` and `answerCount`) — `docs/08`.
- ✅ Active moderation with a user reporting mechanism; content sent within minutes and engagement counts updated within 72 hours.

## Sources
- Qualify outbound links (ugc/sponsored/nofollow) — https://developers.google.com/search/docs/crawling-indexing/qualify-outbound-links
- Pagination — https://developers.google.com/search/docs/specialty/ecommerce/pagination-and-incremental-page-loading
- Faceted navigation — https://developers.google.com/crawling/docs/faceted-navigation
- Prevent user-generated spam (reputation, `noindex` for share pages) — https://developers.google.com/search/docs/monitor-debug/prevent-abuse
- UGC Fresh Data Program — https://developers.google.com/search/docs/appearance/ugc-fresh-data-program
