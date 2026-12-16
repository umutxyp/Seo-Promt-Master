# tools/

The workflow in `prompts/` reasons about a codebase. These two run against a
server. Both matter: reading the repository tells you what the project intends,
and only a request tells you what it actually does. They disagree more often
than anyone expects, and the gap is where the bugs live.

Neither has dependencies. `seo-audit.mjs` needs Node 18+ (global `fetch`);
`seo-smoke.sh` needs `curl` and `awk`. Both are tested on every push against a
healthy and a deliberately broken fixture site (`tests/`, `npm test`).

---

## `seo-audit.mjs` — the thorough pass

```bash
npx github:umutxyp/Seo-Promt-Master --url https://example.com   # no clone needed
node tools/seo-audit.mjs --url https://example.com
node tools/seo-audit.mjs --url https://example.com --max 80 --md report.md --json report.json
node tools/seo-audit.mjs --url http://localhost:3000 --max 20      # against a local build
```

| Flag | Default | |
|---|---|---|
| `--url <origin>` | — | Required |
| `--max <n>` | 40 | Pages fetched |
| `--concurrency <n>` | 4 | Requests in flight at once, across the whole run |
| `--delay <ms>` | 0 | Minimum gap between requests. `--concurrency 1 --delay 2000` audits a rate-limited server one request every 2 s |
| `--timeout <ms>` | 20000 | Per request |
| `--json <file>` | — | Machine-readable report |
| `--md <file>` | — | Human-readable report |
| `--404-paths "<a b>"` | — | Extra template roots to probe for soft 404s |
| `--links <n>` | 50 | Internal link targets checked for errors and redirects (`0` = off) |
| `--no-live-bots` | — | Skip requesting the homepage as each crawler's user agent |
| `--no-field-data` | — | Skip the real-user Core Web Vitals lookup |
| `--fail-on <level>` | `P1` | Exit `1` on `P1`, on `P2` (P1 or P2), or `never` |
| `--user-agent <ua>` | seo-audit UA | Override the User-Agent |
| `--insecure` | — | Skip TLS certificate checks for the whole run — your own self-signed staging server only, and the report says so. Prefer `NODE_EXTRA_CA_CERTS=cert.pem`, which trusts that one certificate and keeps the checks on |
| `--quiet` | — | Summary line only |
| `--version` | — | Print the version |

**Rate limits:** a `429` is never taken at face value. The tool waits (honouring `Retry-After`, otherwise 2 s, 4 s, 8 s), retries, and widens the gap between all its requests while the server keeps sending them; ten clean answers in a row narrow it again. Pages that stay rate-limited are not scored and are reported once, not as one P1 each, with the `--delay` to re-run with.

Environment: `CRUX_API_KEY` (free, from Google Cloud) makes the Core Web Vitals lookup reliable; without it the tool tries PageSpeed Insights' shared keyless quota and says so when it is spent. Local and private origins are never sent anywhere.

Exit code is `1` when a finding at or above `--fail-on` is open (default: any P1), so it can gate a deploy or a CI job.

### What it checks

**Site level** — robots.txt status, size, HTML-instead-of-text, and RFC 9309
resolution (one group per crawler, longest match wins, `Allow` wins ties,
`*`/`$` wildcards) for **30 crawlers**: Googlebot, Bingbot, YandexBot, Applebot
(falling back to the Googlebot group, as Apple documents), DuckDuckBot,
Baiduspider, Yeti (Naver), SeznamBot, and 22 AI crawlers split into training,
AI search and user-triggered. A blocked Googlebot or Bingbot is P1; a large
`Crawl-delay` that Bing obeys is flagged; an AI policy (per-bot groups,
`Content-Signal:` or the AIPREF `__usage_ai-training` group) is a GEO input,
not a defect. A robots.txt answering 429 is treated as the server error Google
treats it as, not as a missing file. Then: sitemap index traversal
(`.xml.gz` included) with nested indexes flagged (Google does not read them),
HTML pages offered as sitemaps, curly quotes in the XML, the 50,000-URL limit,
`lastmod` format (a time without a zone offset is invalid) and credibility,
ignored `priority`/`changefreq`; host consolidation (`http://`, `www` vs bare);
**per-template soft 404s**; bot-protection challenges recognised and reported
once instead of being scored as errors. robots.txt lines Google never applies
(`Noindex:`, misspelt fields, rules before any `User-agent`, paths without a
leading `/`). Redirect chains on the `http://` and `www` variants, and an audit
of the non-canonical host recognised as such.

**Live crawler probe** — the homepage requested with 16 crawler user agents and
a browser's. A crawler refused (403/429/5xx, a challenge, a dropped connection)
while the browser gets 200 is a finding: for search engines with the caveat that
a WAF refusing a *spoofed* crawler is correct, for AI crawlers when robots.txt
allows them (the edge and robots.txt disagree). `402` is reported as
pay-per-crawl. A search crawler served `noindex`, a different canonical, or
under half the browser's words is a finding too. The matrix shows each result.
If the server refuses this tool's own user agent, the report says so and the
tool does not disguise itself. A server that rate-limits the tool is backed off
from, not reported page by page (see Rate limits above).

**Field data** — CrUX p75 LCP, INP and CLS for the origin (or the homepage),
judged against the Core Web Vitals thresholds.

**Page level** — status; sitemap URLs that redirect, error, or that robots.txt
blocks; `noindex` from the robots meta, the `googlebot`/`bingbot` meta **and the
`X-Robots-Tag` header**; canonical presence, uniqueness, absoluteness and
self-reference; title and description presence, length and cross-page
uniqueness; Open Graph completeness; `<html lang>`; viewport; `<h1>` count and
heading-level jumps; raw-HTML word count and whether the page's own subject is
in it (AI crawlers do not run JavaScript); render-critical JS/CSS blocked by
robots.txt; image `alt` and dimensions (`data-src` is not mistaken for `src`);
JSON-LD parse validity, `@type`, `Product` without offers/review/rating,
empty `BreadcrumbList`, and `aggregateRating` with no ratings behind it;
`nosnippet` (Google AI features), `noarchive`/`nocache` and Bing's
`ai-training`/`ai-grounding` preferences on pages; crawlable internal links,
script-only links and non-descriptive anchor text; mixed content; uncompressed
HTML; a canonical to the homepage, or one the `Link` header contradicts; a
sitemap URL whose canonical points elsewhere.

**Across pages** — hreflang **reciprocity** (a one-way set is discarded in
full, so this is only detectable by comparing pages); duplicate titles and
descriptions; **canonical targets** — a canonical pointing at a redirect, an
error or a `noindex` page; **internal links** — the most-linked internal targets
(up to `--links`) that answer with an error or a redirect, skipping
robots.txt-disallowed and logout-style URLs.

### Output

An **SEO Score** with a per-`docs/11`-category breakdown ("where the points
went"), a **GEO Score** across the six `docs/11` GEO rows (heuristic rows are
labelled as such), the **crawler access matrix**, and every finding with its
severity, `docs/` rule and category.

### Sampling

It walks the sitemap and samples across it with a stride, rather than taking the
first N entries. On a catalogue the first N are all one template and would hide
every other. Raise `--max` for wider coverage; the report states how many pages
were actually fetched, and `docs/11` requires a score built on partial coverage
to be labelled provisional.

### What it deliberately cannot see

Content quality (`docs/14`), off-page authority (`docs/17`), and what a crawler
receives from its own verified IPs — the live probe shows what the server does
with a user agent, not what Google's network is served. Core Web Vitals appear
only when CrUX has data for the site (`docs/05`). A high score here means the
technical foundation is sound, not that the site will rank.

---

## `seo-smoke.sh` — the deploy tripwire

```bash
bash tools/seo-smoke.sh https://example.com
SEO_SMOKE_404_PATHS="/ /blog /products /users" bash tools/seo-smoke.sh https://example.com
```

Ten seconds, run after the swap on every deploy. It catches the regressions that
look like nothing in a browser: a staging `noindex` that shipped, a `robots.txt`
that came back empty or blocking, a canonical or JSON-LD block that stopped
rendering, and — per template — a route that started answering 200 for URLs that
do not exist. The `noindex` check reads the robots/googlebot/bingbot meta in
either attribute order **and** the `X-Robots-Tag` header. It also requests the
homepage as Googlebot and as Bingbot: a `noindex` served only to a crawler user
agent fails, and a refused status is a warning (a WAF refusing a spoofed crawler
from your deploy machine is doing its job; confirm with URL inspection).

**Set `SEO_SMOKE_404_PATHS` to your own template roots.** The default only probes
`/`, and a soft 404 is per-template: a Suspense boundary added above one segment
turns that template's 404 into a 200 shell with no visible symptom anywhere else.
This is not hypothetical — it is the check that catches it.

Two deliberate omissions, both of which look like bugs and are not:

- **No `set -o pipefail`.** `grep -q` exits on first match, closing the pipe and
  making `curl` return 23. With pipefail, every successful match would count as a
  failure.
- **`Disallow: /` is only a failure in the group that applies to search
  crawlers.** Blocking `GPTBot` or `Google-Extended` outright is a deliberate
  AI policy (`docs/10`), and flagging it would teach people to ignore
  the script.

### In a deploy script

```bash
npm run build
swap_to_new_release
bash tools/seo-smoke.sh https://example.com || rollback
```

### In CI

```yaml
- run: npm ci && npm run build
- run: npm start & npx --yes wait-on http://localhost:3000
- run: bash tools/seo-smoke.sh http://localhost:3000
- run: node tools/seo-audit.mjs --url http://localhost:3000 --max 25 --md seo-report.md
```
