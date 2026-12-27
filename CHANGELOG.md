# Changelog

Versions follow semver. A major version means the workflow, the file layout or
the scoring changed in a way that makes old output no longer comparable.

## Unreleased

### Changed

- **The December 2026 core update is complete** (`docs/09`): 2–18 December,
  about 16 days. Google posted its start on 16 December, two weeks in, so the
  doc no longer says that nothing moves before the "released" entry. The
  December spam update ran inside it, and both weeks of the usual comparison
  hold a holiday; the measuring section says what to do about it. Reported by
  MichaelVIU (#11).
- **The January 2027 core update is pre-announced** (16 December), with what
  Google says it changes.
- `docs/09` names the Search Status Dashboard's own JSON as the source to keep
  the timeline from.

## 2.5.0 — 2026-12-16

Rate-limited servers. A run against a VDS behind a per-client rate limit
produced 54 P1 findings, one per page, all of them `Returned 429`: the tool
had tripped the limit itself, even with `--concurrency 1`, and reported each
429 as a broken page.

### Changed

- **`--concurrency` now caps the whole run.** Every request to the audited site
  goes through one gate, so host consolidation, the live probe and the page
  audit can no longer add up to more requests in flight than you asked for.
- **`--delay <ms>` (new)** sets a minimum gap between requests.
  `--concurrency 1 --delay 2000` audits a strict server one request every 2 s.
- **A 429 is backed off from, not reported.** The tool waits — honouring
  `Retry-After`, otherwise 2 s, 4 s, 8 s — and retries up to 3 times. While
  the server keeps answering 429 the gap between all requests widens (up to
  8 s); ten clean answers in a row halve it again, back down to `--delay`.
  After three URLs stay rate-limited, retries stop so a run cannot drag on.
  Live-probe requests get one retry and never widen the gap, so a WAF rule
  that rate-limits one bot by name cannot slow the whole audit.
- **Pages that stay rate-limited are one finding, not one P1 each.** They are
  not scored; a single P2 (`docs/12`) lists them, says how far the tool backed
  off and which `--delay` to re-run with, and explains what 429s mean for
  Googlebot (its capacity limit falls; URLs answering 429 for more than 1–2
  days may be dropped). A canonical target that answers 429 is no longer
  reported as broken.
- **The report says when it was rate-limited:** how many 429s, how many
  retries succeeded, the final gap, and whether robots.txt was among them (a
  429 there stops Google crawling the whole site). The JSON report gains
  `rateLimit`. In the live probe, a 429 from a server that also rate-limits the
  tool is shown as `(rate limit)` and not counted as a refusal of that crawler.

### Not added

- **`--resolve` (audit an origin directly, past its CDN).** Crawlers reach a
  site through its CDN, so an audit that skips it measures what no crawler
  sees, and pointing a tool at an origin behind a CDN is also how CDN and WAF
  protection gets bypassed. To audit your own origin, use its own hostname, or
  map the hostname to the origin's IP in your machine's hosts file.

## 2.4.2 — 2026-12-16

Fixes from an independent review of 2.4.1's robots.txt change.

### Fixed

- **A robots.txt redirect loop was reported as a network error.** The tool let
  `fetch` follow up to 20 redirects, so a loop ended as "did not answer" — a P1
  saying Google stops crawling, plus `robotsUnreachable: true` hiding the live
  probe's AI findings. Google follows at least 5 hops and then treats robots.txt
  as a 404, no restrictions (`docs/12`). Redirects are now followed by hand, up
  to 5; past that it is a P2 ("still redirects after 5 hops"). A 6-hop chain
  that ends in a 200 is no longer read as real rules.
- **A robots.txt answering 204 (or another non-200, non-error status) was
  described as a 4xx.** The finding and the crawler section now name the actual
  status. The JSON report gains `robotsStatus`.
- **The 429 case contradicted itself** ("did not answer with 200 or a 4xx"
  next to "429 is the one 4xx it does"). The crawler section now states the
  status it got.
- **Live probe results were invisible when robots.txt was not a 200**, which is
  exactly when the crawler table is empty. They are now listed under the
  crawler section, and the JSON report keeps them in `liveProbe.results`.

## 2.4.1 — 2026-12-16

A consistency pass over the documentation, plus one fix in the auditor.

### Fixed

- **A robots.txt that answers 5xx, 429 or nothing no longer counts as
  permission in the live probe.** It was treated like a missing (4xx)
  robots.txt, so an AI crawler refused at the edge was reported as "robots.txt
  allows it". Google stops crawling a site in that state (`docs/12`), so those
  findings are now left to the robots.txt P1. The JSON report gains
  `robotsUnreachable`, and the crawler section says why no access was resolved.

### Updated

- **Bing's AI controls everywhere they are mentioned.** `docs/01`, `docs/10`,
  `docs/13`, `docs/18`, the public-page checklist and two library prompts named
  `noarchive`/`nocache` as Bing's AI-answer controls with no end date. They now
  add `ai-grounding:disallow`/`ai-training:disallow` (read from 1 Feb 2027) and
  the 1 Mar 2027 cutoff for the old values.
- **`Google-Extended` is no longer described as training-only** in the
  AI-crawler prompt, the robots.txt example in `prompts/04` and the smoke test's
  comments: it also covers grounding in Gemini apps outside Search.
- **Field data is no longer listed as something the tools cannot see.**
  `START.md`, `docs/05`, `docs/11` and `prompts/05` now point to the auditor's
  own CrUX section first.
- **The README sample report** shows the current crawler table (with the live
  column) and the Core Web Vitals section; the FAQ mentions the optional
  `CRUX_API_KEY`. `tools/README.md` describes the smoke test's crawler
  user-agent checks. The monthly-report prompt asks for AI clicks, CTR and
  impression share. `docs/README.md` carries the December 2026 review date.
- **The wiki** was brought up to 2.4: the live probe, the new checks and flags,
  the JSON fields, the smoke test's crawler checks, new troubleshooting entries
  and the December 2026 update timeline.

## 2.4.0 — 2026-12-16

The auditor now checks what the server actually does, not only what robots.txt
and the HTML say. Every new check was run against real sites before release,
and two of them exposed bugs in the auditor itself, fixed below. It was also
compared with the most-used open-source auditors (Lighthouse's SEO audits,
seonaut, squirrelscan, seo-audit-skill and others). From them it takes only the
checks the knowledge base can back with a cited rule.

### New checks in `seo-audit.mjs`

- **Live crawler probe.** The homepage is requested with 16 crawler user agents
  (Googlebot, Bingbot, YandexBot, Applebot, DuckDuckBot, OAI-SearchBot,
  ChatGPT-User, GPTBot, Claude-SearchBot, Claude-User, ClaudeBot, PerplexityBot,
  Perplexity-User, Meta-ExternalAgent, Amazonbot, CCBot) and a browser's.
  - **Refusals:** a refusal (403/429/5xx, a challenge, or a dropped connection)
    while the browser gets 200 is reported, grouped into one finding per kind. A
    refused search crawler is P2, with the caveat that a WAF refusing a spoofed
    crawler is correct. An AI crawler that robots.txt allows is P2 for AI
    search and user-triggered bots and P3 for training bots.
  - **402 pay-per-crawl:** reported as a price, not as a block.
  - **Crawler-only differences:** a search crawler served `noindex` (P1), a
    different canonical (P2), or under half the browser's words (P2).
  - **Report:** the matrix gains a live column.
- **Broken and redirecting internal links.** The most-linked internal targets
  are checked, 50 by default (`--links`). URLs that robots.txt disallows and
  logout-style URLs are skipped, and 401/403/429 are not counted as broken.
- **Real-user Core Web Vitals.** CrUX p75 LCP, INP and CLS, judged against the
  thresholds.
  - **Source:** PageSpeed Insights needs no setup but has a shared keyless quota
    that is often spent, and the report says so when it is. `CRUX_API_KEY`
    makes the lookup reliable.
  - **Privacy:** local and private origins are never sent.
- **robots.txt lines Google never applies:** `Noindex:`, misspelt fields, rules
  before any `User-agent`, and paths without a leading `/`.
- **Mixed content** on HTTPS pages: blockable resources are P2, images and
  media P3. **Uncompressed HTML** is P3.
- **Redirect chains** on the `http://` and `www` variants.
- **Canonical checks:** a canonical pointing to the homepage, a `Link: …;
  rel="canonical"` header that contradicts the HTML (a header-only canonical is
  no longer reported as missing), and a sitemap URL whose canonical points
  elsewhere (now P2).
- **Link quality:** script-only links (`onclick` with no real `href`,
  `javascript:`) and non-descriptive anchor text, in English, Turkish, German,
  French, Spanish and Italian.
- **Sitemap URLs listed more than once.**
- **`seo-smoke.sh`** now requests the homepage as Googlebot and Bingbot. A
  `noindex` served only to a crawler fails the check; a refused status is a
  warning.

### Fixed

- **The `Accept` header.** The auditor sent `Accept: */*`. Some servers answer
  that with errors no crawler ever sees; GitHub returned 400 for `/marketplace`,
  which was reported as a broken link. The auditor now sends the header
  Googlebot sends.
- **Host consolidation when you audit the non-canonical host.** Running
  against `www.` on a site that redirects to the bare host reported "both hosts
  serve 200". It now says which origin to audit instead.
- **Found in review before release, each with a regression test:**
  - a canonical that is not a URL (`href="https://"`) or a malformed `Location`
    header no longer crashes the run;
  - with no robots.txt, AI crawlers that the edge refuses are no longer
    reported as search engines;
  - Core Web Vitals findings are reported beside the SEO Score, not inside it,
    so the score doesn't depend on whether the CrUX lookup could run;
  - a link to a homepage that redirects to a locale is not reported as a link to
    a redirect;
  - a homepage answering 500 is not reported as "refusing the tool";
  - an HTML robots.txt gets one finding, not one per line;
  - trailing-slash variants of fetched pages are still checked;
  - in `seo-smoke.sh`, a `googlebot-news` meta tag or an `X-Robots-Tag` scoped to
    another bot no longer fails the check. The older homepage check had the
    same overbroad pattern and is fixed too.
- **The prompt CSV** (`prompt-library/prompts.csv`) is regenerated. 2.3.0
  changed two prompts without regenerating it, and CI caught that.
- **A server that refuses the tool's own user agent** is reported plainly, with
  the advice to allow the tool or pass `--user-agent` on your own site. The tool
  never disguises itself to get past a site's bot rules.

### Knowledge base

- `docs/12`: the lines Google never applies in robots.txt, compression, and how
  to read a user-agent probe.
- `docs/05`: mixed content, and CrUX from the tool.
- `docs/13`: a canonical to the homepage, and conflicting canonicals.
- `docs/14`: pages that depend on the user agent.
- `docs/10`: the edge and robots.txt must agree, and 402 pay-per-crawl.

## 2.3.0 — 2026-12-16

The November 2026 core update is over, and Google, Bing and Chrome changed a
good deal while it ran. Everything below is taken from the engines' own pages,
checked on 16 December 2026.

### Google's update timeline (`docs/09`)

- **The November 2026 core update completed on 24 November** (13 days 20
  hours). Google has said nothing about its effects beyond the usual core-update
  guidance, so the knowledge base says nothing either. Its first clean
  measurement week falls on Thanksgiving and Black Friday, and `docs/09` now
  says what that means for a week-over-week comparison.
- **December 2026 spam update:** 8–9 December, 1 day 4 hours.
- **The December 2026 core update is pre-announced** (24 November): Google's
  first core update announced before release, about how its systems rank
  content for "longer and more complex questions" and personalized results. As
  of 16 December it has not been released. `docs/09` explains pre-announcements,
  the dashboard feed, and why two updates close together can't be separated.
- **Google's new Ranking pages:** ranking principles, "wait until complete plus
  at least a week", and ranking feedback from Search Console, which is not an
  appeal and changes nothing for one site.

### Generative AI in Google Search (`docs/09`, `docs/10`, `docs/15`)

- **Training and grounding are separate, with separate controls:** a table of
  what the Search generative AI setting, `Google-Extended`, `GoogleOther`, the
  snippet controls and `noindex` each change. `Google-Extended` does not control
  AI Overviews or AI Mode.
- The "AI features and your website" page was retired into the AI
  optimization guide; citations now point at the new controls and attribution
  pages. "Avoid changing a page's date unless the content has substantially
  changed."
- **Search Console's AI reports now have clicks and CTR** (1 December), plus AI
  query groups with an impression share in five bands for groups with more than
  100 impressions. No individual queries.
- **`googsrc=ai-uk`** marks clicks from AI features for UK users (`docs/15`).
- **Favorites** (formerly Preferred sources): the new button attribute and
  labels (`docs/09`).

### Crawling (`docs/06`, `docs/12`, `docs/13`, `docs/02`)

- **Corrected: robots.txt errors.** Google corrected its own table on
  2 December. A 5xx or 429 with **no cached copy stops crawling**; this doc said
  the opposite. DNS and network errors stop crawling and never fall back to a
  cached copy.
- **robots.txt is checked at every redirect hop:** a URL that redirects to a
  disallowed one is reported as blocked itself.
- **Google's lesser-known fetchers** that ignore robots.txt are now documented,
  including `Google-Agent`, `Google-Lens`, `GoogleDocs` and `pageburst`.
  `Storebot-Google` is now a special-case crawler that may ignore robots.txt on
  Merchant Center sites. Google's guide to letting a verified `Google-Agent`
  through bot protection, Web Bot Auth included.
- **Sitemaps:** nested sitemap indexes are not supported, HTML sitemaps can't be
  submitted, a `lastmod` with a time needs a zone offset, and curly quotes break
  the XML.
- **404s:** when to ignore them (usually), why they don't cost crawl budget, why
  blocking them in robots.txt backfires, and why redirecting removed pages to the
  home page makes soft 404s.
- **Accented characters** (`México` / `Mexico`) need no duplicate pages.

### Quality and spam (`docs/14`, `docs/03`)

- Back-button hijacking: what Google acts on, third-party scripts included.
- The UGC Fresh Data Program, for the few platforms it applies to.

### Bing (`docs/18`, `docs/10`)

- **Separate AI training and grounding preferences** replace `noarchive` and
  `nocache`: `__usage_ai-training` in robots.txt, and per page
  `ai-training:disallow` and `ai-grounding:disallow` (or `disallowextended`). Bing
  starts reading them on 1 February 2027. After 1 March 2027, `noarchive` and
  `nocache` no longer count as AI preferences.
- The shared training token now has dates for Microsoft, Google and OpenAI.

### Core Web Vitals (`docs/05`)

- CrUX publishes experimental LCP, INP and CLS that include soft navigations;
  the stable metrics are unchanged, and graduation is aimed at May 2027. No
  threshold changed.

### `seo-audit.mjs`

- **Nested sitemap indexes** are reported (P2). They are still read so the audit
  can sample their URLs.
- **An HTML page offered as a sitemap** (P2), **curly quotes in a sitemap's XML**
  (P2), and **`lastmod` times with no zone offset** (P3).
- **Bing's AI preferences are read as directives.** Before, an unscoped
  `X-Robots-Tag: ai-training:disallow` was taken for a crawler name, and that
  hid a `noindex` after it in the same header. A page relying on
  `noarchive`/`nocache` alone is told they stop being AI preferences after
  1 March 2027, and `ai-grounding:disallow` is reported as a GEO finding.
- The no-response robots.txt message now says what Google does: it stops
  crawling, with no cached copy to fall back on.
- New tests for each of these.

## 2.2.1 — 2026-11-21

What Google has published since the 2.2.0 review. The November 2026 core update
is still rolling out (started 10 November; the Search Status Dashboard shows no
completion yet), so `docs/09` keeps it as "rolling out" — its duration goes into
the timeline once Google marks it complete, and nothing about its effects is
recorded before then.

- **Moving behind a CDN** (`docs/16`, `docs/12`, the infrastructure checklist):
  why crawling speeds up the moment a site is behind an edge network, why a cold
  cache sends that crawl to the origin, and what to do about it — exempt
  verified crawlers from bot challenges, pre-warm the cache, and use 429/503 for
  1–2 days at most. From Google's post of 11 November 2026.
- **Recognising Google Search traffic in analytics and logs** (`docs/15`): the
  `Referer` values Search sends, why Discover and Images look the same, why the
  header is sometimes blank, and why analytics sessions never equal Search
  Console clicks. From the page Google added on 12 November 2026.
- **Search Analytics API** (`docs/15`): `brandedClassification`,
  `type: webMultimodal` and `filterLists`, added on 16 November 2026 — with the
  trap that an ineligible property returns no rows rather than an error.
- **The Performance report's Branded / Non-branded filter and multimodal search
  type** (`docs/15`) were missing from the report table; "filter out brand
  queries" now says how, and where the filter is unavailable.
- The traffic-drop prompt separates a measurement problem (analytics down,
  Search Console flat) from a real drop, and names a newly added CDN as a
  technical cause.
- Fixed: the README still said "reviewed October 2026".

## 2.2.0 — 2026-11-11

The knowledge base re-checked claim by claim against the engines' own
documentation, a sitemap ramp-up for new sites, and an auditor that reads
robots.txt the way Google and Bing do.

### `seo-audit.mjs`

- **A robots.txt answering 429 is a server error.** It was reported as an
  ordinary 4xx ("your rules are ignored"); Google treats 429 like a 5xx and
  stops crawling the site, so it is now a P1 that says so.
- **Bing's Crawl-delay from the default group is caught.** Bing applies a
  `Crawl-delay` in `User-agent: *` even when a `bingbot` group exists.
- **The AIPREF training token** (`User-agent: __usage_ai-training`) counts as
  a deliberate AI-crawler position, like per-bot groups and `Content-Signal`.
- **30 crawlers, up from 24:** Meta-WebIndexer, Meta-ExternalFetcher,
  Amzn-SearchBot, Amzn-User, MistralAI-Index and MistralAI-Training, with the
  Amazonbot, MistralAI-User and Bingbot descriptions corrected.

### Knowledge base — every doc checked against the engines' current documentation

All 18 docs and the 24 verticals were re-read claim by claim against Google,
Bing, Apple, Yandex and the AI operators' own pages (November 2026). The
changes that matter most:

- **Grow a new site's sitemap, don't dump it** (`docs/06`, the workflow, the
  sitemap prompt, `verticals/15`, `16`, `23`): a seed set of the best few
  hundred URLs, then small batches that pass the index threshold, paused when
  *Discovered – currently not indexed* grows — with Google's documented
  reasons, and the schedule clearly marked as practice.
- **FAQ rich results are gone for every site** (7 May 2026), as are the
  sitelinks search box and the rich results retired in 2025. Product,
  review, LocalBusiness, SoftwareApplication, Recipe, JobPosting and Article
  required fields now match Google's pages; ratings aggregated from other
  websites are never allowed, even with attribution.
- **AI features have an opt-out:** the Search Console "Search generative AI"
  setting (`docs/09`, `docs/15`), and Google's own Generative AI performance
  report. Snippet controls govern AI answers at Google, Bing and Apple.
- **robots.txt status codes** as Google documents them (429, the 30-day rule,
  redirects), 429/503 for one or two days at most, and Google's real
  crawl-budget thresholds (`docs/12`).
- **AI crawler table** (`docs/10`): Google's user-triggered fetchers, Amazon,
  Mistral and Meta search crawlers, AIPREF, OpenAI's ads bot.
- Smaller corrections across `docs/01`, `03`, `05`, `07`, `11`, `13`, `14`,
  `16`, `17`, `18` and the verticals — policy names, Google News inclusion,
  Change of Address, disavow, redirects, moved and dead source links.
- **Google's update timeline is current again.** `docs/09` listed core updates
  only up to August 2024; it now carries every ranking update from March 2024 to
  the November 2026 core update (started 10 November, still rolling out), with
  the durations Google published, and points at the Search Status Dashboard as
  the authoritative list.
- **How to measure an update** (`docs/09`): wait for completion plus a full
  week, compare with the week before the rollout began, and don't compare a
  seasonal peak against an ordinary week. Smaller core updates run unannounced,
  so recovery need not wait for the next named one (`docs/09`, `docs/14`).
- **Discover core updates** (`docs/09`, `verticals/12`): the February 2026
  update, Google's stated goals, and what they mean for images, titles and
  clickbait. Traffic-drop diagnosis (`docs/15`, the monitoring prompt) now
  separates a Discover drop from a Search drop.
- **Site reputation abuse in the EEA** (`docs/14`): since 30 August 2026, its
  manual actions no longer affect results for searches in the EEA.
- Fixed: `docs/09` said the helpful content system was "folded into quarterly
  quality signals through 2024–2025"; it became part of core ranking in March
  2024, as `docs/14` already said. `docs/14` no longer dates the "Who, How, and
  Why" guidance to December 2025, and no longer presents a press reading of the
  June 2026 spam update's targets as Google's own statement.

### Security

- **TLS certificates are verified by default, and `--insecure` says what it
  does.** The flag remains an explicit opt-in for your own self-signed staging
  server; it turns verification off for the whole run, so the tool now warns on
  stderr, records `tlsVerified` in the JSON and Markdown reports, and the help
  and guides recommend `NODE_EXTRA_CA_CERTS`, which keeps verification on.
- **HTML is read the way a browser reads it.** An end tag with whitespace or
  attributes before its `>` (`</script >`) no longer leaks a script into the
  page text — which could make a client-rendered shell look server-rendered —
  and comments are stripped. A tag name ends where a browser ends it, so a
  `"</script-x>"` string does not close a script and `<title-bar>` is neither
  the title nor stripped; a comment, script or style left open runs to the end
  of the page. Character references are decoded in one pass: `&amp;lt;` is the
  text `&lt;`, not `<`; numeric references are decoded too.
- The CI workflow's token is limited to `contents: read`.

## 2.1.0 — 2026-10-03

Beyond Google, a prompt library, and an audit tool that now catches what it
claimed to catch.

### `seo-audit.mjs`

- **Every engine, not just Google.** robots.txt is now resolved per RFC 9309
  (one group per crawler, longest match, `Allow` wins ties, `*`/`$`) for 24
  crawlers: Googlebot, Bingbot, YandexBot, Applebot (inheriting the Googlebot
  group, as Apple documents), DuckDuckBot, Baiduspider, Naver's Yeti, SeznamBot
  and 16 AI crawlers. The report prints the full **crawler access matrix**. A
  blocked Bingbot is a P1 — it takes DuckDuckGo, Yahoo and Copilot with it.
- **Checks that were claimed but missing now exist:** canonicals pointing at a
  redirect, an error or a `noindex` page; `noindex` sent in the `X-Robots-Tag`
  header; sitemap URLs that redirect or that robots.txt blocks; render-critical
  scripts and stylesheets blocked for Googlebot (read from the page, instead of
  guessing at `/static/`-style paths whether the site used them or not).
- **New checks:** multiple canonicals, missing viewport, missing `<html lang>`,
  `Product` with no offers/review/rating, empty `BreadcrumbList`,
  `aggregateRating` without `ratingValue`, `nosnippet`/`noarchive`/`nocache`
  (AI-answer controls), a lazy first image on the homepage, `Crawl-delay` that
  throttles Bing, robots.txt served as HTML, an HTTP-only origin.
- **GEO Score**, computed across the six `docs/11` rows, with heuristic rows
  labelled. The SEO Score now shows **where the points went** per category and
  no longer counts the AI-crawler decision against SEO (it is a GEO row).
- **Bot protection is recognised.** A Cloudflare/Akamai/Imperva challenge was
  scored as a P1 on every page — on one production site, eleven false P1s and a
  score of 0. It is now reported once, with what to verify, and not scored.
- Fixed: `data-src` was read as `src`; the soft-404 probe hit `/undefined` for
  the homepage's prefix; host-consolidation probes dropped the port and
  reported `localhost` as its own duplicate; a homepage that redirects (to a
  locale, say) was dropped from the audit instead of followed; the report said
  `1.0.0` whatever the version; `--insecure` was documented but did nothing.
- `.xml.gz` sitemaps; `--fail-on P1|P2|never`; `--404-paths`; `--user-agent`;
  `--version`; input validation. Runs with `npx github:umutxyp/Seo-Promt-Master`.

### `seo-smoke.sh`

- The `noindex` check missed `<meta content="noindex" name="robots">` (attribute
  order), single quotes, `googlebot`/`bingbot` metas and the `X-Robots-Tag`
  header. It now catches all of them.

### Knowledge base

- **`docs/18` Beyond Google** — Bing (and what is built on it), Yandex
  (`Clean-param`, the obsolete `Host:`), Apple/Safari (Applebot,
  Applebot-Extended), Brave, DuckDuckGo, Naver, Seznam, Baidu, and IndexNow.
- **`docs/10`** — the AI-crawler list rebuilt as a provider table (training /
  AI search / user-triggered), retired tokens (`anthropic-ai`, `Claude-Web`)
  called out, `Content-Signal:`, and the snippet controls that govern AI answers.
- `docs/05` no longer lists TTFB as if it were a Core Web Vital; viewport added.
- The README's "FAQ rich results were removed in May 2026" contradicted
  `docs/08` (restricted to government and health sites since August 2023). The
  README now says what the knowledge base says.
- Stale "01–11" ranges across prompts and entry points brought up to 01–18.

### New

- **`prompt-library/`** — 47 copy-paste prompts in 8 categories, plus a
  `prompts.csv` (prompts.chat-compatible) generated from the Markdown.
- **`GUIDE.md`** and **`GUIDE.tr.md`** — usage guides in English and Turkish.
- **`tests/`** and a CI workflow — both tools run against a healthy and a broken
  fixture site; repository checks verify every `docs/NN` citation and relative
  link resolves.
- `package.json`, so the auditor runs with `npx` and `npm test` works.

## 2.0.5 — 2026-08-15

- **Subject matching folds both sides the same way.** A display name carrying
  decorative Unicode and runs of spaces was reported as absent from a page it
  was plainly on: the heading kept its whitespace while the extracted text had
  been collapsed, and mathematical letterforms do not lowercase to their ASCII
  equivalents. Both sides are now normalised before comparison.
- Documented why the check is close to self-satisfying when the page has an
  `<h1>` — that is the answer to the question being asked, not a bug.

## 2.0.4 — 2026-08-15

- **`Content-Signal:` counts as an AI-crawler decision.** The check looked only
  for per-bot `User-agent` groups, so a site declaring `Content-Signal:
  ai-train=no, search=yes, ai-input=yes` — the newer machine-readable form, one
  line saying the same thing — was reported as having no position at all.

## 2.0.3 — 2026-08-15

- **An image whose box is reserved by CSS is no longer reported as a layout-shift
  risk.** Google asks for `width`/`height` *or* reserved space — an aspect-ratio
  box is the documented alternative, not a workaround. The check now recognises
  an image that fills a sized container (`size-full`, `w-full h-full`, `absolute
  inset-0`, an explicit `aspect-*`, or inline sizing) and stays quiet. On one
  site this was 113 findings, every one of them wrong; a checker that noisy is a
  checker people learn to ignore. Genuinely unreserved images are still flagged.

## 2.0.2 — 2026-08-15

- **The client-rendered-shell check no longer cries wolf on unusual names.** A
  profile titled `❦`, a track called `呼喚`: the subject was too short to search
  for, so the check fell back to the page title — and a title is often a
  constructed sentence ("X Discord Profile on Sylon") that appears nowhere in
  the body even on a page that renders perfectly. The title is now a fallback
  only for pages with no `<h1>` at all, and a subject with fewer than four
  characters (after stripping combining marks, punctuation and symbols) is
  skipped rather than guessed at. Every such case seen in testing was a false
  positive, and a check that fires on unusual names is worse than no check.

## 2.0.1 — 2026-08-15

Three fixes to `seo-audit.mjs`, all found by running it across five production
sites rather than by reading it.

- **Thin content and a client-rendered shell are no longer the same finding.**
  A flat word-count threshold reported 29 false P2s on a site whose profile
  pages are server-rendered and simply small. The check now asks whether the raw
  HTML contains the page's own subject — its `<h1>`, or its title with the site
  suffix trimmed. Absent means the content arrives with JavaScript (P2,
  `docs/05`); present but short means there is not much there (P3, `docs/14`).
- **The `<title>` no longer leaks into the body text.** `<head>` was not
  stripped before extracting visible text, so a page whose entire content is
  client-rendered appeared to contain its own subject — because the subject was
  also its title. That silently hid the exact pages the check exists to find.
- **A page with no `<h1>` is judged by its title instead of skipped.** The worst
  shells render their heading client-side too, so "no h1" was excluding the most
  broken pages from the most relevant check.

## 2.0.0 — 2026-08-15

The release that stops this being only a prompt.

### It runs now

- **`tools/seo-audit.mjs`** — a real audit against a live origin or a local
  build. Zero dependencies, Node 18+. Checks robots.txt against RFC 9309 group
  semantics, sitemap traversal and limits, `lastmod` credibility, host
  consolidation, **per-template soft 404s**, canonical self-reference, **hreflang
  reciprocity across pages**, duplicate titles, streamed-metadata visibility,
  raw-HTML content volume, JSON-LD validity, and image dimensions. Emits a
  computed score, Markdown and JSON, and exits `1` on any P1 so it can gate a
  deploy.
- **`tools/seo-smoke.sh`** — the ten-second deploy tripwire: production
  `noindex`, robots.txt sanity, canonical and JSON-LD still rendering, and 404s
  **per template** via `SEO_SMOKE_404_PATHS`.
- **`tools/README.md`** — what each one covers, and the three things they
  deliberately cannot see.

Both were tested against five production sites before release. The audit tool
found two live P1s (a `Disallow: /_next/` blocking render, and a template
soft-404ing an entire section) that a source-only review had not surfaced.

### It installs as a skill

`install.sh` drops the knowledge base into a target project and writes the entry
point each agent actually reads:

| Agent | File |
|---|---|
| Claude Code | `.claude/skills/seo-audit/SKILL.md` |
| Codex, Amp, Jules | `AGENTS.md` |
| Cursor | `.cursor/rules/seo-prompt-master.mdc` |
| Gemini CLI | `GEMINI.md` |
| GitHub Copilot | `.github/copilot-instructions.md` |

Existing `AGENTS.md` / `GEMINI.md` files are appended to rather than replaced,
and re-running is safe.

### The knowledge base grew where it was thinnest

Six new documents, taking it from 11 to 17. The previous docs covered what to
put on a page; these cover the mechanisms around it:

- **`docs/12` Crawling, robots.txt & crawl budget** — RFC 9309 semantics,
  response-code behaviour, the crawler table, capacity vs demand, log analysis.
- **`docs/13` Indexing, canonicals & duplicates** — which instrument for which
  job, the duplicate taxonomy, faceted navigation, soft 404s, reading GSC index
  states, index bloat.
- **`docs/14` Content quality, E-E-A-T & spam policies** — all 16 spam policies,
  the line on AI-assisted content, the directory/UGC threshold rule, manual
  action recovery.
- **`docs/15` Measurement & verification** — Search Console reports, BigQuery,
  the KPI set, and the traffic-drop diagnosis flow.
- **`docs/16` Migrations & incident response** — the five-source URL inventory,
  redirect rules, rollback criteria, hack response.
- **`docs/17` Off-page & entity authority** — link quality, digital PR, disavow
  as a last resort, entity building.

### Fixed

- The `<title>` and canonical of any page whose framework **streams metadata**
  (Next.js 15+ and friends) were previously invisible to head-only parsing. The
  audit tool now reads the whole document and reports the streaming itself as a
  finding, since bots that stop at `</head>` genuinely do see an untitled page.
- hreflang validation is case-insensitive, per Google. `zh-tw` is not an error.

## 1.0.0

Initial release: `docs/01`–`11`, `verticals/01`–`24`, the five-phase prompt
workflow, checklists, templates, and the `docs/11` scoring rubric.
