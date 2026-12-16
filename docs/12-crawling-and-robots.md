# 12 — Crawling, robots.txt & Crawl Budget

`docs/01` covers what you tell a crawler once it arrives. This covers whether it arrives at all.

## The pipeline, and why the distinction matters

```
DISCOVERY → CRAWLING → RENDERING → INDEXING → RANKING → SERVING
```

- ⚠️ **Each stage is independent and none guarantees the next.** Being crawled does not mean being indexed; being indexed does not mean ranking. Almost every "SEO problem" is really a question of *which link in this chain is broken*, and the fix is completely different at each one.
- Diagnostic order, in this order: reachable (`curl -I` → 200?) → crawl-allowed (URL Inspection) → renders (Test live URL → view rendered HTML) → indexed (`site:`) → correct canonical → has impressions → has clicks. A page with impressions and no clicks is a title/snippet problem, not a crawl problem, and treating it as one wastes weeks.

## robots.txt is a specification, not a convention

It is **RFC 9309**. The rules are exact:

- ✅ Only `https://host:port/robots.txt` is read. There is no such thing as a subdirectory robots.txt.
- ✅ It is **per scheme, host and port**. `https://example.com`, `https://www.example.com` and `http://example.com` each have their own file. Subdomains are independent — `cdn.example.com/robots.txt` governs the CDN alone.
- ✅ Google processes at most **500 KiB**; everything after is ignored. (RFC 9309 sets 500 KiB as the minimum a crawler must parse, so other engines may read more — don't rely on it.) UTF-8.
- ⚠️ **Response codes change the meaning entirely:**

| Code | Googlebot behaviour |
|---|---|
| 200 | Rules apply |
| 4xx (incl. 404/410) **except 429** | **File treated as absent → everything is crawlable** |
| 429, 5xx | **Nothing is crawled for the first 12 hours** while Google retries. Up to 30 days: the last good cached copy is used — and **with no cached copy, Google stops crawling the site**. After about 30 days: if the site is otherwise available, Google behaves as if there is no robots.txt; if the site has general availability problems, it stops crawling and keeps requesting robots.txt |
| DNS or network error (timeout, reset connection) | Google "generally stops crawling the site until the issue is resolved" and, unlike 5xx and 429, does **not** fall back to a cached copy |
| 3xx | Followed for at least 5 hops; after that, treated as a 404 (no restrictions) |

- ⚠️ Google corrected this table on 2 Dec 2026 to match how its crawlers already behaved: the "no cached copy" case stops crawling (older copies of this doc said the opposite), and timeouts are no longer grouped with 5xx.
- ❌ **Don't serve robots.txt from the application layer if that layer can 503.** A maintenance window then stops crawling site-wide. Serve it statically or at the edge.

### Matching rules people get wrong

- A crawler obeys **exactly one group** — the most specific `User-agent` match. Rules from the `*` group are **not merged in**.
- Path matching is a **prefix**: `Disallow: /a` also blocks `/abc`.
- Wildcards: `*` (any sequence), `$` (end of string).
- On conflict, the **longest** rule wins; on equal length, **`Allow`** wins.
- ⚠️ Case: paths are case-sensitive, user-agent names are not.
- ⚠️ **A `Disallow` rule is a path, and a locale prefix is part of the path.** `Disallow: /panel` does not cover `/tr/panel`. On a multilingual site this is the single most common crawl-budget leak — every blocked section quietly stays open under every locale prefix.

### Lines Google never applies

Google reads four fields — `user-agent`, `allow`, `disallow`, `sitemap` — and ignores invalid lines silently, so a broken rule fails without a sound:

- ❌ **`Noindex:` (and `Nofollow:`) in robots.txt** — never supported; Google stopped honouring it on 1 Sep 2019. Use the robots meta tag or `X-Robots-Tag` on a crawlable URL (`docs/01`).
- ❌ A rule **before any `User-agent:` line** belongs to no group.
- ❌ A **misspelt field** (`Dissallow:`, `User agent:`) is an invalid line, ignored.
- ⚠️ A rule's path must start with `/` (or `*`); paths are matched from the root.
- `tools/seo-audit.mjs` flags all four.

### What robots.txt does not do

- ❌ **It does not prevent indexing.** A blocked URL can still be indexed from external links, as a URL-only result.
- ❌ **`Disallow` and `noindex` cancel each other out.** Google must crawl a page to see its `noindex`. If you block it, the directive is never read. To remove a page: allow crawling **and** serve `noindex`.
- ❌ It is not privacy. The file is public; listing a secret path advertises it.

## Google's crawlers (2026)

| Token | Purpose | robots-controllable |
|---|---|---|
| `Googlebot` | Search, Images, Video, News, Discover | Yes |
| `Googlebot-Image` / `-Video` / `-News` | Per-surface crawling | Yes |
| `Storebot-Google` | Merchant sites, incl. carts and checkout, under Merchant Center agreements | **Not always** — a special-case crawler since Dec 2026: may ignore robots.txt (even `*` groups) for Merchant Center sites; verify against `special-crawlers.json` |
| `Google-InspectionTool` | Rich Results Test / URL Inspection — **does not affect ranking** | Yes |
| `GoogleOther` | General-purpose / one-off research crawls | Yes |
| `Google-Extended` | **Training, and grounding outside Search, for Gemini and similar products.** A control token, not a crawler. Blocking it does **not** affect Search inclusion or ranking, and does not control AI Overviews / AI Mode (that is Search Console's Search generative AI setting — `docs/09`) | Yes |
| `Google-Safety` | Abuse scanning | **No** — ignores robots.txt |

- ⚠️ **User-triggered fetchers and special-case crawlers generally ignore robots.txt**, because a person or a contract asked for the fetch. Google documented a dozen existing ones in Nov 2026 so they can be recognised in logs: `Google-Agent`, `Google-Lens`, `GoogleImageProxy`, `Google Web Preview`, `Chrome-Lighthouse`, `Google-Apps-Script`, `AppEngine-Google`, `Google-Cloud-Tasks`, `APIs-Google` (its documented UA string gained a missing semicolon — update any hard-coded match), and the special-case `GoogleDocs`, `Google-Calendar-Importer`, `PlayStore-Google`, `pageburst` (Ads landing-page quality and safety). None of them is a Search ranking crawler; don't block them to "save crawl budget", and don't read them as Googlebot in log analysis.
- ✅ **Let verified `Google-Agent` through bot protection** if the site wants Google's agents to act for users. Google's guide: match the IP against `user-triggered-agents.json` and, where present, verify the Web Bot Auth signature (`Signature-Agent: g="https://agent.bot.goog"`); "for verified requests, skip bot challenges"; put that allow rule before ASN, managed-bot and AI-agent category blocks; exempt its ranges from per-IP rate limits, since many users share them.
- Other engines' crawlers (Bing, Yandex, Apple, DuckDuckGo, Baidu, Naver, Seznam) and how they read robots.txt differently are in `docs/18`. AI crawlers are in `docs/10`.
- ✅ **Check what the server does, not only what robots.txt says.** A WAF, a CDN bot rule or app code that sniffs user agents can refuse a crawler robots.txt allows, or serve it a different page. `tools/seo-audit.mjs` requests the homepage with 16 crawler user agents and a browser's, and compares status, `noindex`, canonical and word count. Read the result as a probe, not a verdict: the real crawler comes from verified IPs, and a WAF that refuses a *spoofed* `Googlebot` from an ordinary IP is working correctly. A refusal is confirmed only by the engine's own URL inspection and crawl stats.
- ⚠️ **User-agent strings are trivially spoofed.** Verify real Googlebot by reverse DNS (`*.googlebot.com` / `*.google.com`) or against Google's published IP ranges before whitelisting anything in a WAF.

## Crawl budget

```
actual crawling = min(crawl capacity limit, crawl demand)
```

- **Capacity limit** is how much your server can take without degrading. It rises when responses are fast and **falls quickly** on 5xx, 429 and timeouts — and recovers slowly.
  - ⚠️ That is why crawling **increases** right after a site moves behind a CDN: the edge answers fast, the limit goes up, and every uncached URL is still fetched from the origin (`docs/16`).
- **Demand** is how much Google *wants* to crawl you, from three inputs: perceived unique inventory (duplicates inflate it wastefully), popularity, and staleness (how often content genuinely changes).

**Who needs to care:** Google writes its crawl-budget guide for **1M+ unique pages changing about weekly**, **10,000+ pages changing daily**, or sites with a large share of URLs stuck in *Discovered – currently not indexed*. Below that, hygiene is usually enough — but a **new site** with few links has little crawl demand at any size, which is why `docs/06` ramps its sitemap up gradually.

### Raising capacity
- ✅ Cut server response time. This is the strongest single lever; a practical target (not a Google number) is **< 300 ms** average, with 1 s as the alarm threshold.
- ✅ Drive 5xx/429/timeouts toward zero — as a practical target, keep non-2xx in Crawl Stats **under 1%**.
- ✅ Support **HTTP 304**: honour `If-Modified-Since` / `If-None-Match` and return Not Modified for unchanged content.
- ✅ HTTP/2 or better; avoid fanning assets across many hosts.

### Directing demand
- ✅ Eliminate duplicate URL inventory — the same content behind 20 parameter combinations is 20× the waste.
- ✅ Block genuinely worthless sections in **robots.txt**, not with `noindex` (a `noindex` page is still crawled every time).
- ✅ Return **404/410** for permanently removed content; prefer it to blocking, because blocked URLs linger in the queue longer.
- ✅ Break redirect chains — every hop is a separate crawl request.
- ✅ **Compress HTML.** Google's crawlers accept gzip, deflate and Brotli and advertise them in `Accept-Encoding`; an uncompressed response spends crawl capacity on bytes it didn't need.
- ⚠️ **robots.txt is checked at every redirect hop.** If an allowed URL redirects to a URL that robots.txt blocks, "the original URL is also considered blocked, and reported as such in Search Console." A *Blocked by robots.txt* report on a URL you never disallowed usually means its redirect target is disallowed.
- ✅ Close crawl traps: infinite calendars, unbounded filter combinations, endless pagination.

### Things that do not raise crawl budget (myths)
`Crawl-delay` (Google ignores it — but **Bing obeys it**, so a leftover value can throttle Bing; `docs/18`) · sitemap `<priority>`/`<changefreq>` (ignored) · a high Lighthouse score (the signal is *response time*, not the score) · `nofollow` on internal links (the URL is still discovered) · "budget optimisation" on a small site (there is no problem to solve).

## Log analysis — the only source of ground truth

```bash
# Status-code distribution for Googlebot
grep -i 'Googlebot' access.log | awk '{print $9}' | sort | uniq -c | sort -rn

# The 50 most-crawled paths — is the budget going anywhere useful?
grep -i 'Googlebot' access.log | awk '{print $7}' | sed 's/?.*//' | sort | uniq -c | sort -rn | head -50

# Sitemap URLs that have never been crawled
comm -23 <(sort sitemap-urls.txt) <(grep -i Googlebot access.log | awk '{print $7}' | sort -u)

# AI crawler volume (see docs/10)
grep -Ei 'GPTBot|OAI-SearchBot|ChatGPT-User|ClaudeBot|Claude-SearchBot|Claude-User|PerplexityBot|Perplexity-User|Google-Extended|Meta-External|Meta-WebIndexer|Amazonbot|Amzn-|CCBot|Bytespider|DuckAssistBot|MistralAI|Applebot' access.log \
  | awk '{print $1, $7}' | sort | uniq -c | sort -rn | head -30
```

Look for: crawl requests concentrated on worthless paths, important templates crawled rarely (weeks apart means an internal-linking or sitemap problem), the 3xx/4xx/5xx ratio, and fake Googlebot traffic.

## Measurement

GSC → **Settings → Crawl stats**: total request trend, average response time, response-code distribution, file type, purpose (discovery vs refresh), and Googlebot type.

- ⚠️ Serving Googlebot 429/500/503 slows crawling, but only as an emergency brake: Google advises against doing it for **longer than 1–2 days** — if Googlebot sees these codes on the same URL for multiple days, the URL may be dropped from the index.
- ⚠️ WAF and bot-protection rules that catch Googlebot show up as a sudden 403/503 spike in Crawl Stats. On Cloudflare, verify the "Verified Bots" allow rule. Google's crawlers cannot pass a CAPTCHA or a challenge page; a blanket rule left on makes pages drop out of Search (`docs/16`).

## Checklist
- [ ] robots.txt returns 200, is under 500 KiB, and has an absolute `Sitemap:` line
- [ ] No critical CSS/JS/image path is disallowed (`/_next/`, `/static/`, `/assets/`)
- [ ] No URL carries both `Disallow` and `noindex`
- [ ] Locale-prefixed variants of every `Disallow` rule are covered
- [ ] AI crawler policy is a written decision, not a template default (`docs/10`)
- [ ] Crawl Stats: average response < 300 ms, 5xx under 1% (practical targets)
- [ ] Googlebot verified by reverse DNS and allowed through the WAF

## Sources
- Managing crawl budget for large sites — https://developers.google.com/crawling/docs/crawl-budget
- Google common crawlers — https://developers.google.com/crawling/docs/crawlers-fetchers/google-common-crawlers
- Verifying Googlebot — https://developers.google.com/crawling/docs/crawlers-fetchers/verify-google-requests
- How Google interprets robots.txt (status codes, size limit, supported fields) — https://developers.google.com/crawling/docs/robots-txt/robots-txt-spec
- Unsupported rules in robots.txt (`noindex`, retired 1 Sep 2019) — https://developers.google.com/search/blog/2019/07/a-note-on-unsupported-rules-in-robotstxt
- Google's crawlers: supported content encodings (gzip, deflate, Brotli) — https://developers.google.com/crawling/docs/crawlers-fetchers/overview-google-crawlers
- Troubleshoot crawling errors (robots.txt checked at every redirect hop) — https://developers.google.com/search/docs/crawling-indexing/troubleshoot-crawling-errors#not_crawled_should_be
- Google crawling documentation changelog (new fetchers, Storebot-Google, robots.txt 429 wording) — https://developers.google.com/crawling/docs/changelog
- Google special-case crawlers — https://developers.google.com/crawling/docs/crawlers-fetchers/google-special-case-crawlers
- Allow Google-Agent — https://developers.google.com/crawling/docs/crawlers-fetchers/allow-google-agent
- Reduce Googlebot's crawl rate (429/500/503 for 1–2 days at most) — https://developers.google.com/crawling/docs/crawlers-fetchers/reduce-crawl-rate
- Moving to a CDN: crawl rate, cold caches and bot protection (Nov 2026) — https://developers.google.com/search/blog/2026/11/crawling-cdn
- RFC 9309, Robots Exclusion Protocol — https://www.rfc-editor.org/rfc/rfc9309.html
- HTTP status codes and network errors — https://developers.google.com/crawling/docs/troubleshooting/http-status-codes
