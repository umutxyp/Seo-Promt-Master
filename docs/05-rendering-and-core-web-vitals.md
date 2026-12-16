# 05 — Rendering & Core Web Vitals (JavaScript SEO)

## Rendering strategy

- ⚠️ **Dynamic rendering is no longer recommended** — Google explicitly calls it a *temporary workaround*, not a long-term solution.
- ✅ Use **SSR** (server-side rendering), **static rendering (SSG)**, or **hydration** instead.
- Google's guidance by app type:
  - **SSR** → content-heavy, SEO-critical, e-commerce (full HTML → fast first load + strong indexing).
  - **SSG** → infrequently changing content (build-time HTML, cacheable, very fast); ❌ not for highly dynamic apps.
  - **CSR** → highly interactive apps; ⚠️ slow first load + SEO challenges → **not** for content that must rank.
- ⚠️ Googlebot renders JS in **three phases: crawl → render → index.** Every 200 page is queued for rendering unless a robots directive blocks it. A `noindex` in the served HTML **may** make Google skip rendering and JS — so JavaScript can't be relied on to remove it. Pages answering **non-200** (a 404, for example) may not be rendered either, so an error page's client-side content is never seen.
- ✅ Even though Googlebot runs JS, prefer SSR/pre-render (speed + not all crawlers run JS).

## The CSR trap (most common real bug)

If a list/detail page fetches its data client-side (`useEffect` + `fetch`) with **no server-side initial data**, the initial HTML is empty — crawlers see no content and no internal links. **Fix:** fetch server-side and pass initial props (SSR/SSG/ISR).

## Mobile-first indexing & content parity

- ⚠️ **Google indexes with a mobile crawler by default, for every site — this is not opt-in and there is no desktop-first fallback.** Whatever the mobile Googlebot sees in the rendered HTML is what gets indexed and ranked.
- ✅ **Content parity is the actual requirement, not "mobile-friendly."** Text, headings, metadata, internal links, and structured data that exist on desktop must also exist (in the DOM) on mobile. A common real bug: a responsive layout that hides secondary content, a data table, or extra internal links behind a "desktop only" breakpoint using `display:none` conditioned on viewport, or a separate lighter mobile template that drops content to save bandwidth.
- ✅ Declare a **viewport** (`<meta name="viewport" content="width=device-width, initial-scale=1">`). Without one, mobile browsers and the mobile crawler render a shrunken desktop layout.
- ✅ Content behind an **accordion, tab, or "read more" toggle is fine** — Google reads the full DOM regardless of what's visually collapsed. The problem is content that's **absent from the mobile DOM entirely**, not content that's merely collapsed.
- ✅ Audit this by diffing the **rendered HTML** (not just the visual layout) at a mobile viewport against desktop for the same route — same check technique as the CSR trap above, just comparing two renders of the same page instead of source vs. rendered.

## SPA correctness

- ✅ Return meaningful HTTP status codes: real **404** for missing, 401 for auth. Avoid **soft-404** (200 for a "not found" page).
- ✅ Use the History API (real URLs), not `#`-fragment routing. Give each screen a unique URL.
- ✅ Put indexable text in the DOM itself, not in CSS-generated `content:` — practical advice; don't count on text that exists only in a stylesheet.
- ❌ **No mixed content.** On an HTTPS page, browsers block "blockable" `http://` resources — scripts, stylesheets, iframes — and upgrade or block images and media. Google renders with Chrome, so a script loaded over `http://` never runs for Googlebot either.
- ✅ Use content-fingerprinted asset filenames (`main.2bb85551.js`) so Google re-fetches updates.

## Core Web Vitals (Google's targets)

| Metric | Good |
|---|---|
| **LCP** (Largest Contentful Paint) | < 2.5 s |
| **CLS** (Cumulative Layout Shift) | < 0.1 |
| **INP** (Interaction to Next Paint) | < 200 ms |

- ⚠️ **SPAs: soft navigations are being measured, not yet scored.** Since Oct 2026 CrUX publishes *experimental* LCP, INP and CLS that include client-side (soft) navigations (`experimental_*_with_softnavs`). The stable Core Web Vitals "remain unchanged" meanwhile; Chrome aims to graduate the new metrics in **May 2027**, after which Search Console switches to them. An SPA that looks good today only because its route changes are invisible to CrUX should check the experimental numbers now.

TTFB (Time to First Byte, < 800 ms is web.dev's "good") is **not** a Core Web Vital and has no ranking threshold. It is a diagnostic: a slow TTFB explains a slow LCP. Report it as context, never as a standalone pass/fail finding.

- **LCP:** reference the LCP image with `<img src>` or `<link rel=preload>` (**not** `data-src`), give it `fetchpriority="high"`, and **never** `loading="lazy"` on it. (~73% of mobile LCPs are images; many are undiscoverable in initial HTML due to JS lazy-loaders.)
- **INP:** break up long JS tasks (>50 ms) with yield points (`scheduler.yield()`, `async/await`), code-split, and remove unused JS.
- **CLS:** set explicit `width`/`height` (or `aspect-ratio`) on images; animate `transform`/`opacity`, not layout properties (`margin`/`top`/`left`).

## Field data vs. lab data (know which one you're actually reporting)

- ⚠️ **Google's ranking-relevant Core Web Vitals come from CrUX field data** — real Chrome users' actual page loads over the trailing 28 days — not from a single simulated Lighthouse/PageSpeed run. A perfect Lighthouse score does **not** guarantee a page passes Core Web Vitals, and a page can fail CrUX while looking fine in one lab run.
- ✅ Without field data (the audit tool's CrUX lookup below, or Phase 5), an audit can only produce **lab-style, source-code-derived heuristics** (is the LCP image eager? are images dimensioned?) — this correlates with but is **not the same measurement** as CrUX. Always label CWV findings from a source-only audit as heuristic estimates, never as "the page's CWV score."
- ✅ `tools/seo-audit.mjs` fetches CrUX p75 values itself — through PageSpeed Insights with no setup, or the CrUX API when `CRUX_API_KEY` is set (free; the keyless quota is shared and often spent). Local and private origins are never sent.
- ✅ When the audit tool, Phase 5 or another live tool provides real field/CrUX-based numbers, prefer those and say so explicitly — that's the only measurement that reflects what Google actually uses for ranking.

## Sources
- JavaScript SEO basics — https://developers.google.com/search/docs/crawling-indexing/javascript/javascript-seo-basics
- Dynamic rendering (workaround) — https://developers.google.com/search/docs/crawling-indexing/javascript/dynamic-rendering
- Rendering on the web — https://developers.google.com/solutions/content-driven/hosting/rendering
- Core Web Vitals — https://web.dev/articles/vitals · https://web.dev/articles/top-cwv
- Mobile-first indexing best practices — https://developers.google.com/search/docs/crawling-indexing/mobile/mobile-sites-mobile-first-indexing
- Chrome UX Report (CrUX) — https://developer.chrome.com/docs/crux
- CrUX experimental soft-navigation metrics (Oct 2026; graduation aimed at May 2027) — https://web.dev/blog/crux-experimental-soft-navs
- Responsive web design basics (viewport) — https://web.dev/articles/responsive-web-design-basics
- Time to First Byte — https://web.dev/articles/ttfb
- Mixed content (blockable vs upgradable) — https://developer.mozilla.org/en-US/docs/Web/Security/Mixed_content
- CrUX API — https://developer.chrome.com/docs/crux/api
