#!/usr/bin/env node
/**
 * seo-audit — the part of SEO Prompt Master that runs instead of reasoning.
 *
 * An agent reading a repository can tell you what the code intends. It cannot
 * tell you what the server actually returns, whether hreflang sets are
 * reciprocal across pages it never opened, or whether a template quietly
 * answers 200 for a URL that does not exist. This does.
 *
 * Zero dependencies. Node 18+ (needs global fetch).
 *
 *   node tools/seo-audit.mjs --url https://example.com
 *   node tools/seo-audit.mjs --url https://example.com --max 80 --json report.json --md report.md
 *   node tools/seo-audit.mjs --url https://staging.example --insecure
 *   npx github:umutxyp/Seo-Promt-Master --url https://example.com
 *
 * Every finding carries a docs/ citation. If a check cannot be traced to a rule
 * in the knowledge base, it does not belong here.
 *
 * Google is the reference engine, but not the only one that reads robots.txt.
 * The access matrix in the report resolves the rules for Bing, Yandex, Apple,
 * DuckDuckGo, Baidu, Naver, Seznam and the AI crawlers too (docs/10, docs/18).
 */

import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

// ─────────────────────────────────────────────────────────────────────────────
// Arguments
// ─────────────────────────────────────────────────────────────────────────────

const args = process.argv.slice(2);
const opt = (name, fallback = null) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? fallback : args[i + 1];
};
const flag = (name) => args.includes(`--${name}`);

const BASE = opt("url");
const MAX_PAGES = Number(opt("max", 40));
const CONCURRENCY = Number(opt("concurrency", 4));
const TIMEOUT_MS = Number(opt("timeout", 20000));
const DELAY_MS = Number(opt("delay", 0));
const JSON_OUT = opt("json");
const MD_OUT = opt("md");
const QUIET = flag("quiet");
const FAIL_ON = String(opt("fail-on", "P1")).toUpperCase();
const EXTRA_404 = (opt("404-paths", "") || "").split(/[\s,]+/).filter(Boolean);
const LINK_BUDGET = Number(opt("links", 50));
const LIVE_BOTS_ON = !flag("no-live-bots");
const FIELD_DATA_ON = !flag("no-field-data");

const VERSION = (() => {
  try {
    return readFileSync(new URL("../VERSION", import.meta.url), "utf8").trim();
  } catch {
    return "dev";
  }
})();

if (flag("version")) {
  console.log(VERSION);
  process.exit(0);
}

if (!BASE || flag("help") || flag("h")) {
  console.log(`
seo-audit ${VERSION} — live technical SEO + GEO audit

  --url <origin>        Site to audit (required). e.g. https://example.com
  --max <n>             Max pages to fetch (default 40)
  --concurrency <n>     Parallel requests (default 4)
  --timeout <ms>        Per-request timeout (default 20000)
  --delay <ms>          Minimum gap between requests (default 0). With
                        --concurrency 1 the audit is fully sequential. A 429 is
                        always retried after Retry-After or a backoff, and the
                        gap grows on its own while the server keeps sending them
  --json <file>         Write the machine-readable report
  --md <file>           Write the human-readable report
  --404-paths "<a b>"   Extra template roots to probe for soft 404s (e.g. "/blog /products")
  --links <n>           Internal link targets to check for 4xx/5xx/redirects (default 50, 0 = off)
  --no-live-bots        Skip requesting the homepage as each major crawler's user agent
  --no-field-data       Skip the real-user Core Web Vitals lookup (CrUX via PageSpeed
                        Insights; set CRUX_API_KEY for a reliable quota)
  --fail-on <level>     Exit 1 on: P1 (default), P2 (P1 or P2), or never
  --user-agent <ua>     Override the request User-Agent
  --insecure            Skip TLS certificate checks for this whole run — only for
                        your own staging/local server with a self-signed
                        certificate. Prefer NODE_EXTRA_CA_CERTS=<cert.pem> (that
                        server's certificate or its CA): it keeps checks on.
  --quiet               Only print the summary
  --version             Print the version

Exit code is 1 if a finding at or above --fail-on is open, else 0 — so it can gate a deploy.
`);
  process.exit(BASE ? 0 : 1);
}

if (!Number.isFinite(LINK_BUDGET) || LINK_BUDGET < 0) {
  console.error("--links must be 0 or a positive number");
  process.exit(2);
}
if (!Number.isFinite(DELAY_MS) || DELAY_MS < 0) {
  console.error("--delay must be 0 or a positive number of milliseconds");
  process.exit(2);
}
for (const [name, value] of [["max", MAX_PAGES], ["concurrency", CONCURRENCY], ["timeout", TIMEOUT_MS]]) {
  if (!Number.isFinite(value) || value < 1) {
    console.error(`--${name} must be a positive number`);
    process.exit(2);
  }
}
if (!["P1", "P2", "NEVER"].includes(FAIL_ON)) {
  console.error("--fail-on must be P1, P2 or never");
  process.exit(2);
}

let ORIGIN;
try {
  ORIGIN = new URL(/^https?:\/\//i.test(BASE) ? BASE : `https://${BASE}`).origin;
} catch {
  console.error(`Not a URL: ${BASE}`);
  process.exit(2);
}

/* Certificates are verified unless the caller explicitly says otherwise.
 *
 * `--insecure` exists for one case: auditing your own staging or local server
 * behind a self-signed certificate. fetch has no per-request switch for that, so
 * it turns verification off for every host this run touches — a sitemap or a
 * redirect on another host included. NODE_EXTRA_CA_CERTS=<cert.pem> trusts that
 * server's certificate (or its CA) instead and keeps verification on, which is
 * why the help recommends it. Either way, the report records whether certificates were
 * checked, so an unverified run is never mistaken for a verified one. */
if (flag("insecure")) process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
const TLS_VERIFIED = process.env.NODE_TLS_REJECT_UNAUTHORIZED !== "0";
if (!TLS_VERIFIED) {
  console.error(
    `TLS certificates are NOT verified in this run (${flag("insecure") ? "--insecure" : "NODE_TLS_REJECT_UNAUTHORIZED=0"}) — use it only against a server you control.`,
  );
}

const UA =
  opt("user-agent") ||
  `Mozilla/5.0 (compatible; seo-audit/${VERSION}; +https://github.com/umutxyp/Seo-Promt-Master)`;

// ─────────────────────────────────────────────────────────────────────────────
// Findings
// ─────────────────────────────────────────────────────────────────────────────

/**
 * P1 — the page may not be indexed at all (crawl/index blocker).
 * P2 — indexed but misrepresented (structured data, duplication, rendering).
 * P3 — hygiene and polish.
 */
const findings = [];

/**
 * Every finding also names the docs/11 rubric row it costs points in, so the
 * report can say *where* the score went rather than only how much of it.
 * `geo` findings feed the GEO Score and are kept out of the SEO Score — the
 * SEO rubric in docs/11 has no AI-crawler row.
 */
const CATEGORIES = {
  indexability: "Indexability & crawl foundation",
  rendering: "Rendering & mobile parity",
  structured: "Structured data",
  metadata: "Metadata quality",
  i18n: "Internationalization",
  links: "Headings, semantics & links",
  images: "Images",
  field: "Core Web Vitals (field data)",
  geo: "GEO (AI search readiness)",
};
const add = (severity, doc, where, message, evidence, category = "indexability") =>
  findings.push({ severity, doc, category, where, message, evidence });

const log = (...a) => {
  if (!QUIET) console.error(...a);
};

// ─────────────────────────────────────────────────────────────────────────────
// Fetching
// ─────────────────────────────────────────────────────────────────────────────

const cache = new Map();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Every request to the audited site goes through one gate: at most
// --concurrency in flight, and starts spaced by --delay. The gap widens on its
// own while the server answers 429, the way a crawler's capacity limit falls on
// 429s (docs/12) — the tool slows down instead of hammering a rate limit.
// SEO_AUDIT_BACKOFF_MS scales the waits (default 1000; the tests shrink it).
const BACKOFF_ENV = process.env.SEO_AUDIT_BACKOFF_MS;
const BACKOFF_UNIT = BACKOFF_ENV && Number(BACKOFF_ENV) >= 0 ? Number(BACKOFF_ENV) : 1000;
const gate = { delay: DELAY_MS, next: 0, active: 0, queue: [] };
async function acquire() {
  if (gate.active < CONCURRENCY) gate.active++;
  else await new Promise((resolve) => gate.queue.push(resolve)); // the slot is handed over, not re-counted
  const now = Date.now();
  const at = Math.max(now, gate.next);
  gate.next = at + gate.delay;
  if (at > now) await sleep(at - now);
}
function release() {
  const waiter = gate.queue.shift();
  if (waiter) waiter();
  else gate.active--;
}

// What the run saw of the server's rate limiting, for the report.
const rateLimit = { hits: 0, recovered: 0, gaveUp: [], robots: false, retriesStopped: false, maxDelayMs: DELAY_MS, streak: 0 };
const retryAfterMs = (value) => {
  if (!value) return null;
  if (/^\s*\d+\s*$/.test(value)) return Number(value) * 1000;
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : null;
};

async function get(url, options = {}) {
  const { redirect = "manual", method = "GET", binary = false, ua = UA } = options;
  const key = `${method} ${redirect} ${binary} ${ua} ${url}`;
  if (cache.has(key)) return cache.get(key);
  // The tool's own requests get up to 3 retries on a 429; a crawler user agent
  // in the live probe gets one, so a WAF rule that rate-limits a bot by name
  // cannot stretch the run. After 3 URLs stay rate-limited, retries stop.
  const own = ua === UA;
  const maxRetries = rateLimit.retriesStopped ? 0 : own ? 3 : 1;
  let result;
  for (let attempt = 0; ; attempt++) {
    await acquire();
    try {
      result = await fetchOnce(url, options);
    } finally {
      release();
    }
    if (result.status !== 429) {
      if (attempt > 0 && own) rateLimit.recovered++;
      // Ten answers in a row without a 429 halve the widened gap, back down to
      // --delay: slow down fast, recover slowly, like a crawler's capacity limit.
      if (own && gate.delay > DELAY_MS && ++rateLimit.streak >= 10) {
        gate.delay = Math.max(DELAY_MS, Math.floor(gate.delay / 2));
        rateLimit.streak = 0;
      }
      break;
    }
    if (own) {
      rateLimit.streak = 0;
      rateLimit.hits++;
      if (/\/robots\.txt$/.test(new URL(url).pathname)) rateLimit.robots = true;
      gate.delay = Math.max(gate.delay, Math.min(Math.max(gate.delay * 2, BACKOFF_UNIT), BACKOFF_UNIT * 8));
      rateLimit.maxDelayMs = Math.max(rateLimit.maxDelayMs, gate.delay);
    }
    if (attempt >= maxRetries) {
      if (own && maxRetries > 0) {
        rateLimit.gaveUp.push(url);
        if (rateLimit.gaveUp.length >= 3 && !rateLimit.retriesStopped) {
          rateLimit.retriesStopped = true;
          log(`  the server keeps answering 429 — no more retries; the remaining 429s are recorded as they come`);
        }
      }
      break;
    }
    const wait = Math.min(retryAfterMs(result.headers["retry-after"]) ?? BACKOFF_UNIT * 2 ** (attempt + 1), 60000);
    if (own && attempt === 0) log(`  429 from ${new URL(url).pathname} — waiting ${Math.round(wait / 100) / 10}s, then retrying (gap between requests now ${gate.delay} ms)`);
    await sleep(wait);
  }
  cache.set(key, result);
  return result;
}

async function fetchOnce(url, { redirect = "manual", method = "GET", binary = false, ua = UA, timeout = TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  const t0 = Date.now();
  let result;
  try {
    const res = await fetch(url, {
      method,
      redirect,
      signal: controller.signal,
      // The Accept header Googlebot sends. Some servers answer `*/*` with a
      // 400 or an API response no crawler ever sees.
      headers: { "User-Agent": ua, Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" },
    });
    // Time to response headers: the closest a fetch gets to what a crawler's
    // capacity budget reacts to (docs/12). Context, never a pass/fail (docs/05).
    const headersMs = Date.now() - t0;
    const contentType = res.headers.get("content-type") || "";
    let body = "";
    // Error bodies are kept: a 403 is only interpretable once you can see
    // whether it is the application refusing or a bot-protection challenge.
    if (method !== "HEAD" && (res.status < 300 || res.status >= 400)) {
      if (binary) {
        // Sitemaps may be served as .xml.gz files — a gzip *file*, not a gzip
        // Content-Encoding, so fetch does not unpack it for us.
        let buffer = Buffer.from(await res.arrayBuffer());
        if (buffer[0] === 0x1f && buffer[1] === 0x8b) buffer = gunzipSync(buffer);
        body = buffer.toString("utf8");
      } else if (!contentType.includes("image/") && !contentType.includes("font/")) {
        body = await res.text();
      }
    }
    result = {
      ok: true,
      status: res.status,
      headers: Object.fromEntries(res.headers.entries()),
      location: res.headers.get("location"),
      body,
      url,
      finalUrl: res.url || url,
      headersMs,
    };
  } catch (error) {
    result = { ok: false, status: 0, headers: {}, body: "", url, error: String(error) };
  } finally {
    clearTimeout(timer);
  }
  return result;
}

async function pool(items, worker, size = CONCURRENCY) {
  const out = [];
  let cursor = 0;
  const runners = Array.from({ length: Math.min(size, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      out[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// Minimal HTML extraction
//
// A real parser would be better and would also be a dependency. These patterns
// only ever read <head> metadata and coarse body structure, which is regular
// enough in practice; anything subtler is left to the agent reading the page.
// ─────────────────────────────────────────────────────────────────────────────

/* What a reader would see: comments, scripts, styles and the document head
 * removed.
 *
 * The head matters. `<title>` is text, and left in, it lands in the extracted
 * body — so a page whose entire content arrives with JavaScript would appear to
 * "contain its own subject" purely because the subject is also its title. That
 * is precisely the page this tool needs to catch. `<title>` is stripped
 * separately as well, because a framework that streams metadata emits it
 * outside `</head>`.
 *
 * An end tag may carry whitespace or attributes before its `>` — `</script >`
 * closes a script in every browser — so every end tag below allows for it, or
 * the rest of a script would leak into the text. Comments, scripts and styles
 * go in one pass so that whichever opens first wins, as it does in a browser: a
 * commented-out `<script>` is a comment, and `<!--` inside a script is script.
 *
 * A tag name ends where a browser ends it — at whitespace, `/` or `>` — hence
 * `[\t\n\f\r />]` after each name. A word boundary would also end it at a
 * hyphen: `<title-bar>` would be read as a title and stripped, and a
 * `"</script-x>"` string inside a script would close the script and leak the
 * rest of it into the text. A comment, script, style, noscript or title left
 * open runs to the end of the document, as it does in a browser — only
 * `</head>` may be left out, because the head closes by itself — and `<!-->`
 * is an empty comment. An end tag cut off by the end of the document ends
 * there too, which also keeps a run of stray `</script ` from rescanning the
 * rest of the page once each. */
const stripped = (html) =>
  html
    .replace(
      /<!--(?:-?>|[\s\S]*?(?:--!?>|$))|<script[\t\n\f\r />][\s\S]*?(?:<\/script(?:[\t\n\f\r /][^>]*)?(?:>|$)|$)|<style[\t\n\f\r />][\s\S]*?(?:<\/style(?:[\t\n\f\r /][^>]*)?(?:>|$)|$)/gi,
      " ",
    )
    .replace(/<noscript[\t\n\f\r />][\s\S]*?(?:<\/noscript(?:[\t\n\f\r /][^>]*)?(?:>|$)|$)/gi, " ")
    .replace(/<head[\t\n\f\r />][\s\S]*?<\/head(?:[\t\n\f\r /][^>]*)?(?:>|$)/gi, " ")
    .replace(/<title[\t\n\f\r />][\s\S]*?(?:<\/title(?:[\t\n\f\r /][^>]*)?(?:>|$)|$)/gi, " ");

/* Character references, decoded in a single pass so that a decoded `&` can
 * never start another reference: `&amp;lt;` is the text "&lt;", not "<". */
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s = "") =>
  s
    .replace(/&(?:#(\d+)|#x([\da-f]+)|(amp|lt|gt|quot|apos|nbsp));/gi, (_, dec, hex, name) => {
      if (name) return ENTITIES[name.toLowerCase()];
      const code = dec ? Number(dec) : parseInt(hex, 16);
      const valid = code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff);
      return valid ? String.fromCodePoint(code) : "\uFFFD";
    })
    .trim();

/* Markup to text. Every tag becomes a space, never "", so the words either side
 * of one stay two words; character references are decoded last, so an escaped
 * `&lt;b&gt;` is text the page shows rather than a tag to strip. */
const textOf = (markup) => decode(markup.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ");

const attr = (tag, name) => {
  // Anchored on whitespace so `src` never matches inside `data-src`, nor `name`
  // inside `data-name` — a lazy-loader's placeholder is not the image.
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return m ? decode(m[2] ?? m[3] ?? m[4] ?? "") : null;
};

const GENERIC_ANCHOR = new Set([
  "click here", "click this", "here", "this", "go", "start", "right here", "more", "learn more", "read more", "more info", "link",
  "buraya tıklayın", "buraya tıkla", "tıklayın", "tıkla", "devamı", "devamını oku", "daha fazla", "detaylar",
  "hier klicken", "hier", "mehr", "weiterlesen", "mehr erfahren", "cliquez ici", "ici", "en savoir plus", "lire la suite",
  "haga clic aquí", "aquí", "más", "leer más", "clicca qui", "qui", "leggi di più",
]);
function parsePage(html) {
  const headMatch = html.match(/<head[\t\n\f\r />][\s\S]*?<\/head(?:[\t\n\f\r /][^>]*)?(?:>|$)/i);
  const head = headMatch ? headMatch[0] : html;

  /**
   * Metadata is read from the whole document, not just <head>.
   *
   * Frameworks that stream (Next.js 15+ among them) flush <head> early and emit
   * <title>, canonical and hreflang later in the stream. Browsers and Google's
   * renderer hoist those into the head; a regex over <head> alone would report
   * a fully-tagged page as having no title at all. <svg><title> is stripped
   * first so an inline icon cannot masquerade as the page title.
   */
  const doc = html.replace(/<svg[\t\n\f\r />][\s\S]*?<\/svg(?:[\t\n\f\r /][^>]*)?(?:>|$)/gi, " ");
  const tags = (re) => doc.match(re) || [];

  const titleMatch = doc.match(/<title(?:[\t\n\f\r /][^>]*)?>([\s\S]*?)<\/title(?:[\t\n\f\r /][^>]*)?(?:>|$)/i);
  const title = titleMatch ? textOf(titleMatch[1]) : null;
  const metas = tags(/<meta\b[^>]*>/gi);
  const links = tags(/<link\b[^>]*>/gi);
  const streamedMetadata = Boolean(
    headMatch && titleMatch && !/<title/i.test(head),
  );

  const metaByName = (name) => {
    const t = metas.find(
      (m) => (attr(m, "name") || "").toLowerCase() === name.toLowerCase(),
    );
    return t ? attr(t, "content") : null;
  };
  const metaByProperty = (prop) => {
    const t = metas.find(
      (m) => (attr(m, "property") || "").toLowerCase() === prop.toLowerCase(),
    );
    return t ? attr(t, "content") : null;
  };

  const linksRel = (rel) =>
    links.filter((l) => (attr(l, "rel") || "").toLowerCase().split(/\s+/).includes(rel));

  const canonicalTags = linksRel("canonical");
  const canonicalTag = canonicalTags[0];
  const alternates = linksRel("alternate")
    .map((l) => ({ hreflang: attr(l, "hreflang"), href: attr(l, "href") }))
    .filter((a) => a.hreflang && a.href);

  const body = stripped(html);
  const headings = [...body.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\b[^>]*>/gi)].map((m) => ({
    level: Number(m[1]),
    text: textOf(m[2]).slice(0, 120),
  }));

  const images = [...body.matchAll(/<img\b[^>]*>/gi)]
    .map((m) => m[0])
    .map((tag) => ({
      src: attr(tag, "src"),
      alt: attr(tag, "alt"),
      width: attr(tag, "width"),
      height: attr(tag, "height"),
      loading: attr(tag, "loading"),
      hasAltAttribute: /\balt\s*=/i.test(tag),
      /* Is this image's box already reserved by CSS?
       *
       * Google asks for width/height *or* a reserved space — an aspect-ratio
       * box is the documented alternative, not a workaround. An image that
       * fills a sized container (`size-full`, `w-full h-full`, `absolute
       * inset-0`, an explicit `aspect-*`) has its space reserved before the
       * bytes arrive, and reporting it as a layout-shift risk is noise. It was
       * 113 findings on one site, all of them wrong, which is how a checker
       * teaches people to ignore it. */
      cssSized:
        /\b(size-full|w-full|h-full|inset-0|aspect-|object-(cover|contain))\b/.test(
          attr(tag, "class") || "",
        ) || /\b(width|height|aspect-ratio)\s*:/i.test(attr(tag, "style") || ""),
    }));

  const anchors = [...body.matchAll(/<a\b[^>]*>/gi)]
    .map((m) => ({ href: attr(m[0], "href"), rel: attr(m[0], "rel") }))
    .filter((a) => a.href);
  // Links a crawler cannot follow: a script handler with no real href (docs/04).
  const jsOnlyLinks = [...body.matchAll(/<a\b[^>]*>/gi)].filter((m) => {
    const href = (attr(m[0], "href") || "").trim();
    return /\bonclick\s*=/i.test(m[0]) ? !href || href === "#" || /^javascript:/i.test(href) : /^javascript:/i.test(href);
  }).length;
  // Anchor text that says nothing about the destination (docs/04).
  const genericAnchors = [...body.matchAll(/<a\b[^>]*\bhref\s*=[^>]*>([\s\S]*?)<\/a(?:[\t\n\f\r /][^>]*)?>/gi)]
    .map((m) => textOf(m[1]).trim().toLowerCase().replace(/[.…:»›→!]+$/, "").trim())
    .filter((t) => GENERIC_ANCHOR.has(t));

  const jsonLdRaw = [
    ...html.matchAll(
      /<script[\t\n\f\r /][^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script(?:[\t\n\f\r /][^>]*)?(?:>|$)/gi,
    ),
  ].map((m) => m[1]);

  const text = textOf(body);

  /* Render-critical assets, read from the raw document. If robots.txt blocks
   * one of these for Googlebot, the rendered page is not the page you see. */
  const assets = [
    ...[...html.matchAll(/<script\b[^>]*>/gi)].map((m) => attr(m[0], "src")),
    ...links
      .filter((l) => /stylesheet|modulepreload|preload/i.test(attr(l, "rel") || ""))
      .map((l) => attr(l, "href")),
  ].filter(Boolean);

  return {
    title,
    description: metaByName("description"),
    robots: metaByName("robots"),
    googlebot: metaByName("googlebot"),
    bingbot: metaByName("bingbot"),
    viewport: metaByName("viewport"),
    canonical: canonicalTag ? attr(canonicalTag, "href") : null,
    canonicalCount: new Set(canonicalTags.map((t) => attr(t, "href"))).size,
    assets,
    /* Extractable structure for GEO (docs/10): content an answer engine can
     * lift whole — lists and tables — and a heading outline to lift it from. */
    lists: (body.match(/<(ul|ol|table|dl)\b/gi) || []).length,
    subheadings: headings.filter((h) => h.level === 2 || h.level === 3).length,
    alternates,
    lang: (html.match(/<html\b[^>]*\blang\s*=\s*["']([^"']+)["']/i) || [])[1] || null,
    og: {
      title: metaByProperty("og:title"),
      description: metaByProperty("og:description"),
      image: metaByProperty("og:image"),
      url: metaByProperty("og:url"),
      type: metaByProperty("og:type"),
    },
    twitterCard: metaByName("twitter:card"),
    headings,
    images,
    anchors,
    jsOnlyLinks,
    genericAnchors,
    jsonLdRaw,
    streamedMetadata,
    wordCount: text.split(/\s+/).filter(Boolean).length,
    textSample: text.slice(0, 400),
    /* Does the raw HTML actually contain what the page is about?
     *
     * Computed here, against the full text, because the caller only keeps a
     * sample — and the subject of a page is as likely to be halfway down it as
     * in the first 400 characters.
     *
     * The h1 is the best statement of the subject, but the worst pages do not
     * have one: a shell that renders everything client-side often renders its
     * heading there too. So the title is the fallback, with the site-name
     * suffix trimmed off — "Uspomene by Ana Bekuta | Beatra" is about a song,
     * and matching on "Beatra" would pass every page on the site.
     */
    subjectRendered: (() => {
      const heading = headings.find((h) => h.level === 1)?.text?.trim() ?? "";
      const fromTitle = (title ?? "")
        .split(/\s+[|·—–-]\s+/)[0]
        .trim();
      /* The title is a fallback for pages with no h1 at all, not for pages
       * whose h1 is merely short.
       *
       * A title is often a constructed sentence — "shxrky.022 Discord Profile
       * on Sylon" — and that sentence does not appear anywhere in the body even
       * on a page that renders perfectly. Falling back to it whenever the h1
       * was short turned every symbol-named profile into a false positive. If
       * the page has a heading, that heading is the subject; if it cannot be
       * judged, the honest answer is to not judge it. */
      const subject = heading.length > 0 ? heading : fromTitle;

      /* A subject has to be long enough to be searched for.
       *
       * Some pages are titled with a single symbol or two ideographs — a
       * display name of "❦", a track called "呼喚". Combining marks (U+20DF and
       * friends) attach to whatever precedes them once the text is normalised,
       * so a substring test on one of those fails even when the name is plainly
       * on the page. Every such case observed in testing was a false positive,
       * and a check that cries wolf on unusual names is worse than no check.
       *
       * Counted after stripping marks, punctuation and symbols, so "❦" is one
       * character and "呼喚" is two — neither is enough to conclude anything. */
      const meaningful = subject
        .normalize("NFKD")
        .replace(/[\p{M}\p{P}\p{S}\s]/gu, "");
      if (meaningful.length < 4) return null;

      /* Both sides folded the same way before comparing.
       *
       * A display name like "♚          𝐐𝐀𝐘𝐒" is on the page, but the
       * extracted text has had its runs of whitespace collapsed while the
       * heading string still carries them, and the mathematical letterforms
       * lowercase differently from their ASCII equivalents. Comparing a raw
       * subject against normalised text reports a rendered page as an empty
       * shell. Fold decoration away on both sides and what is left is the
       * question actually being asked: does the page contain its own name? */
      const fold = (value) =>
        value
          .normalize("NFKD")
          .toLowerCase()
          .replace(/[\p{M}\p{P}\p{S}]/gu, "")
          .replace(/\s+/g, " ")
          .trim();

      const needle = fold(subject).slice(0, 24).trim();
      if (needle.length < 4) return null;

      /* Note that when the subject came from an `<h1>`, this is close to
       * self-satisfying — the heading is itself part of the extracted text. That
       * is deliberate, not an oversight. The question is "does the raw HTML say
       * what this page is about", and a server-rendered `<h1>` answers it: the
       * subject is there before any JavaScript runs. The pages this catches are
       * the ones with no heading in the HTML at all, which is what a shell that
       * renders its own title client-side looks like. Whether such a page then
       * has *enough* content is the word-count question below, and a different
       * finding with a different fix. */
      return fold(text).includes(needle);
    })(),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// URL helpers
// ─────────────────────────────────────────────────────────────────────────────

/** Resolves a URL from markup or a header, or null when it does not parse. A
 *  template that emits `href="https://"` must cost a finding, not the run. */
const absUrl = (u, base) => {
  try {
    return new URL(u, base).toString();
  } catch {
    return null;
  }
};

const sameOrigin = (u) => {
  try {
    return new URL(u, ORIGIN).origin === ORIGIN;
  } catch {
    return false;
  }
};

/** Compare URLs the way a canonical check has to: ignore the fragment and the
 *  trailing-slash difference, but never ignore the query — `?page=2` is a
 *  different page and treating it as the same one is how pagination gets
 *  wrongly reported as canonicalised. */
function normalize(u) {
  try {
    const url = new URL(u, ORIGIN);
    url.hash = "";
    if (url.pathname.length > 1 && url.pathname.endsWith("/")) {
      url.pathname = url.pathname.slice(0, -1);
    }
    return url.toString();
  } catch {
    return u;
  }
}

/**
 * hreflang values are case-insensitive per Google, so `zh-tw` is as valid as
 * `zh-TW` and flagging the lowercase form is noise. What genuinely gets a line
 * dropped is a malformed value: an underscore instead of a hyphen, a bare
 * country code, or a region that is not ISO 3166-1 alpha-2 / UN M.49.
 */
const ISO_LANG = /^([a-z]{2,3})(-[a-z]{4})?(-([a-z]{2}|\d{3}))?$|^x-default$/i;

// ─────────────────────────────────────────────────────────────────────────────
// Site-level checks
// ─────────────────────────────────────────────────────────────────────────────

/**
 * robots.txt, parsed and *resolved* — not just pattern-matched.
 *
 * RFC 9309: a crawler obeys exactly one group (the most specific user-agent
 * match, merged if it appears more than once, `*` only as a fallback); paths are
 * prefix matches with `*` and `$`; the longest matching rule wins and `Allow`
 * wins a tie. Getting any of that wrong produces findings that are confidently
 * false, which is worse than no finding.
 */
function parseRobotsGroups(text) {
  const groups = [];
  let current = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === "user-agent") {
      if (!current || current.started) {
        current = { agents: [], rules: [], crawlDelay: null, started: false };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
    } else if (current && (key === "disallow" || key === "allow")) {
      current.started = true;
      // An empty Disallow means "nothing is disallowed" — it is not a rule.
      if (value) current.rules.push({ allow: key === "allow", path: value });
    } else if (current && key === "crawl-delay") {
      current.started = true;
      current.crawlDelay = Number(value);
    }
  }
  return groups;
}

/**
 * Lines Google reads differently from what their author meant (docs/12). Google
 * supports `user-agent`, `allow`, `disallow` and `sitemap`; other engines add a
 * few fields of their own. Anything else is a typo or a rule nobody obeys.
 */
const KNOWN_ROBOTS_FIELDS = new Set(["user-agent", "allow", "disallow", "sitemap", "crawl-delay", "clean-param", "host", "content-signal", "request-rate", "visit-time"]);
function lintRobots(text) {
  const unknown = [];
  let sawAgent = false;
  let orphan = null;
  let noindexLine = null;
  let badPath = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon === -1) {
      unknown.push(line);
      continue;
    }
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === "user-agent") sawAgent = true;
    else if ((key === "allow" || key === "disallow") && !sawAgent) orphan ??= line;
    else if (key === "noindex" || key === "nofollow") noindexLine ??= line;
    else if (!KNOWN_ROBOTS_FIELDS.has(key)) unknown.push(line);
    if ((key === "allow" || key === "disallow") && value && !/^[/*]/.test(value)) badPath ??= line;
  }
  if (orphan) {
    add("P2", "docs/12", "/robots.txt", `"${orphan}" comes before any \`User-agent:\` line, so it belongs to no group and no crawler applies it.`, null);
  }
  if (noindexLine) {
    add("P2", "docs/12", "/robots.txt", `"${noindexLine}" — robots.txt has no \`noindex\`; Google stopped reading it in 2019 and the URLs stay indexable. Use a robots meta tag or \`X-Robots-Tag\` on a crawlable URL.`, null);
  }
  if (badPath) {
    add("P3", "docs/12", "/robots.txt", `"${badPath}" — a rule's path must start with \`/\` (or \`*\`); Google matches paths from the root, so this one matches nothing.`, null);
  }
  if (unknown.length) {
    add("P3", "docs/12", "/robots.txt", `${unknown.length} line(s) no crawler understands (e.g. "${unknown[0].slice(0, 60)}"). A misspelt \`Disallow\` is silently ignored, which is how a block that "is in robots.txt" never applies.`, { lines: unknown.slice(0, 5) });
  }
}

/** The rules one crawler actually obeys. `fallbacks` lets Applebot inherit the
 *  Googlebot group when it has none of its own, which is what Apple documents. */
function rulesFor(groups, tokens, fallbacks = []) {
  for (const set of [tokens, ...fallbacks.map((f) => [f]), ["*"]]) {
    const matched = groups.filter((g) => g.agents.some((a) => set.includes(a)));
    if (matched.length) {
      return {
        via: matched[0].agents.find((a) => set.includes(a)),
        rules: matched.flatMap((g) => g.rules),
        crawlDelay: matched.map((g) => g.crawlDelay).find((d) => d != null) ?? null,
      };
    }
  }
  return { via: null, rules: [], crawlDelay: null };
}

const ruleRegex = new Map();
function robotsPatternMatches(pattern, path) {
  if (!ruleRegex.has(pattern)) {
    const anchored = pattern.endsWith("$");
    const body = (anchored ? pattern.slice(0, -1) : pattern)
      .split("*")
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*");
    ruleRegex.set(pattern, new RegExp(`^${body}${anchored ? "$" : ""}`));
  }
  return ruleRegex.get(pattern).test(path);
}

function isAllowed(resolved, pathWithQuery) {
  if (pathWithQuery === "/robots.txt") return true;
  let best = null;
  for (const rule of resolved.rules) {
    if (!robotsPatternMatches(rule.path, pathWithQuery)) continue;
    if (
      !best ||
      rule.path.length > best.path.length ||
      (rule.path.length === best.path.length && rule.allow)
    ) {
      best = rule;
    }
  }
  return best ? best.allow : true;
}

const pathOf = (u) => {
  const url = new URL(u, ORIGIN);
  return url.pathname + url.search;
};

/**
 * Who is allowed in. `kind` drives severity: blocking a search engine loses an
 * audience; blocking an AI trainer is a policy (docs/10), not a defect.
 */
const CRAWLERS = [
  { name: "Googlebot", tokens: ["googlebot"], kind: "search", engine: "Google (and Brave, which follows Googlebot rules)" },
  { name: "Bingbot", tokens: ["bingbot", "msnbot"], kind: "search", engine: "Bing, plus DuckDuckGo and Yahoo results (largely Bing-sourced) and Copilot answers built on Bing", crawlDelayFromDefault: true },
  { name: "YandexBot", tokens: ["yandexbot", "yandex"], kind: "search", engine: "Yandex" },
  { name: "Applebot", tokens: ["applebot"], fallbacks: ["googlebot"], kind: "search", engine: "Apple — Siri, Spotlight, Safari Suggestions" },
  { name: "DuckDuckBot", tokens: ["duckduckbot"], kind: "search", engine: "DuckDuckGo's own crawler" },
  { name: "Baiduspider", tokens: ["baiduspider"], kind: "search", engine: "Baidu" },
  { name: "Yeti", tokens: ["yeti"], kind: "search", engine: "Naver" },
  { name: "SeznamBot", tokens: ["seznambot"], kind: "search", engine: "Seznam" },
  { name: "OAI-SearchBot", tokens: ["oai-searchbot"], kind: "ai-search", engine: "ChatGPT search" },
  { name: "ChatGPT-User", tokens: ["chatgpt-user"], kind: "ai-user", engine: "ChatGPT, fetching on a user's request" },
  { name: "GPTBot", tokens: ["gptbot"], kind: "ai-training", engine: "OpenAI model training" },
  { name: "Claude-SearchBot", tokens: ["claude-searchbot"], kind: "ai-search", engine: "Claude search" },
  { name: "Claude-User", tokens: ["claude-user"], kind: "ai-user", engine: "Claude, fetching on a user's request" },
  { name: "ClaudeBot", tokens: ["claudebot"], kind: "ai-training", engine: "Anthropic model training" },
  { name: "PerplexityBot", tokens: ["perplexitybot"], kind: "ai-search", engine: "Perplexity search index" },
  { name: "Perplexity-User", tokens: ["perplexity-user"], kind: "ai-user", engine: "Perplexity, fetching on a user's request" },
  { name: "Google-Extended", tokens: ["google-extended"], kind: "ai-training", engine: "Gemini training & grounding (not Search)" },
  { name: "Applebot-Extended", tokens: ["applebot-extended"], kind: "ai-training", engine: "Apple model training (not Siri/Spotlight)" },
  { name: "Meta-ExternalAgent", tokens: ["meta-externalagent"], kind: "ai-training", engine: "Meta model training" },
  { name: "Meta-WebIndexer", tokens: ["meta-webindexer"], kind: "ai-search", engine: "Meta AI search results and citations" },
  { name: "Meta-ExternalFetcher", tokens: ["meta-externalfetcher"], kind: "ai-user", engine: "Meta AI, fetching on a user's request (may bypass robots.txt)" },
  { name: "Amazonbot", tokens: ["amazonbot"], kind: "ai-training", engine: "Amazon products and services; may train Amazon AI models" },
  { name: "Amzn-SearchBot", tokens: ["amzn-searchbot"], kind: "ai-search", engine: "Alexa and Amazon search experiences (not AI training)" },
  { name: "Amzn-User", tokens: ["amzn-user"], kind: "ai-user", engine: "Alexa, fetching on a user's request" },
  { name: "CCBot", tokens: ["ccbot"], kind: "ai-training", engine: "Common Crawl (feeds many models)" },
  { name: "Bytespider", tokens: ["bytespider"], kind: "ai-training", engine: "ByteDance model training" },
  { name: "DuckAssistBot", tokens: ["duckassistbot"], kind: "ai-search", engine: "DuckDuckGo AI answers" },
  { name: "MistralAI-User", tokens: ["mistralai-user"], kind: "ai-user", engine: "Mistral Vibe, fetching on a user's request" },
  { name: "MistralAI-Index", tokens: ["mistralai-index"], kind: "ai-search", engine: "Mistral search index (not AI training)" },
  { name: "MistralAI-Training", tokens: ["mistralai-training"], kind: "ai-training", engine: "Mistral model training" },
];

/**
 * The user agents the live probe sends. robots.txt says what a crawler may
 * fetch; only a request shows what the server actually gives it. Edge rules
 * ("block AI bots", WAF bot scores) and app-level user-agent sniffing act on
 * these strings, so the token is what matters, not the exact version.
 */
const BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const LIVE_UAS = {
  Googlebot: "Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
  Bingbot: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm) Chrome/143.0.0.0 Safari/537.36",
  YandexBot: "Mozilla/5.0 (compatible; YandexBot/3.0; +http://yandex.com/bots)",
  Applebot: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15 (Applebot/0.1; +http://www.apple.com/go/applebot)",
  DuckDuckBot: "DuckDuckBot/1.1; (+http://duckduckgo.com/duckduckbot.html)",
  "OAI-SearchBot": "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; OAI-SearchBot/1.4; +https://openai.com/searchbot",
  "ChatGPT-User": "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot",
  GPTBot: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.4; +https://openai.com/gptbot)",
  "Claude-SearchBot": "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-SearchBot/1.0; +https://www.anthropic.com)",
  "Claude-User": "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +https://www.anthropic.com)",
  ClaudeBot: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)",
  PerplexityBot: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)",
  "Perplexity-User": "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Perplexity-User/1.0; +https://perplexity.ai/perplexity-user)",
  "Meta-ExternalAgent": "meta-externalagent/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)",
  Amazonbot: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Amazonbot/0.1; +https://developer.amazon.com/support/amazonbot) Chrome/119.0.6045.214 Safari/537.36",
  CCBot: "CCBot/2.0 (https://commoncrawl.org/faq/)",
};
// A dropped connection (reset, closed) is a refusal too; a timeout is not
// evidence of anything.
const dropped = (res) => res.status === 0 && !/abort|timeout/i.test(res.error || "");
const refused = (res) => res.status === 401 || res.status === 403 || res.status === 429 || res.status >= 500 || isChallenge(res) || dropped(res);

async function checkLiveCrawlers(homeUrl) {
  const base = await get(homeUrl, { redirect: "follow", ua: BROWSER_UA });
  const baseOk = base.status === 200 && !isChallenge(base);
  const isHtml = (r) => /text\/html|application\/xhtml/i.test(r.headers["content-type"] || "");
  const basePage = baseOk && isHtml(base) ? parsePage(base.body) : null;
  const baseNoindex = basePage ? directivesFor("googlebot", basePage, base.headers["x-robots-tag"]).noindex : false;

  const probes = await pool(Object.entries(LIVE_UAS), async ([name, ua]) => {
    const res = await get(homeUrl, { redirect: "follow", ua });
    return { name, res };
  }, Math.min(CONCURRENCY, 4));

  const live = {};
  const refusedSearch = [];
  const refusedAi = [];
  const refusedTraining = [];
  for (const { name, res } of probes) {
    const entry = robotsTxt.matrix.find((m) => m.name === name) || CRAWLERS.find((c) => c.name === name);
    const kind = entry?.kind ?? "search";
    // A 4xx robots.txt means no restrictions, so every crawler is allowed. A
    // 5xx, 429 or no answer is not permission: Google stops crawling (docs/12),
    // so no crawler counts as "allowed by robots.txt" here.
    const allowed = robotsTxt.groups.length ? entry?.allowedRoot !== false : !robotsTxt.unreachable;
    const challenge = isChallenge(res);
    live[name] = res.status === 0 ? (dropped(res) ? "connection dropped" : "timeout") : challenge ? `${res.status} challenge` : String(res.status);
    // A browser that is refused too means the site refuses this network, not
    // this crawler — nothing about the crawler can be concluded.
    if (!baseOk || (res.status === 0 && !dropped(res))) continue;
    // A server that rate-limits this tool too makes a 429 here ambiguous: it
    // may be the request rate, not the user agent.
    if (res.status === 429 && rateLimit.hits) {
      live[name] += " (rate limit)";
      continue;
    }
    const answer = challenge ? "a bot challenge" : dropped(res) ? "by dropping the connection" : res.status;

    if (res.status === 402) {
      // Pay-per-crawl (e.g. Cloudflare's): a price, not a block — still a
      // policy the AI-crawler position should account for (docs/10).
      live[name] += " 💳";
      if (kind !== "search" && allowed) {
        add("P3", "docs/10", "/", `The server answers 402 Payment Required to the ${name} user agent: a pay-per-crawl gate. robots.txt allows ${name}, so the decision lives at the edge — record it in the AI-crawler policy.`, { status: 402 }, "geo");
      }
      continue;
    }
    if (refused(res)) {
      live[name] += " ⛔";
      if (kind === "search") refusedSearch.push(`${name} (${answer})`);
      else if (allowed) (kind === "ai-training" ? refusedTraining : refusedAi).push(`${name} (${answer})`);
      continue;
    }
    if (res.status !== 200 || !basePage || !isHtml(res)) continue;

    // Same URL, same moment, different user agent: anything that changes here
    // is the server deciding by user agent — dynamic rendering or cloaking.
    const page = parsePage(res.body);
    const noindex = directivesFor("googlebot", page, res.headers["x-robots-tag"]).noindex;
    if (kind === "search" && noindex && !baseNoindex) {
      add("P1", "docs/14", "/", `The homepage is \`noindex\` for the ${name} user agent but not for a browser. Serving crawlers different directives is how a site deindexes itself without anyone seeing it.`, null, "indexability");
    }
    if (kind === "search" && page.canonical && basePage.canonical && normalize(page.canonical) !== normalize(basePage.canonical)) {
      add("P2", "docs/13", "/", `The ${name} user agent gets canonical ${page.canonical}; a browser gets ${basePage.canonical}. Canonicals must not depend on who asks.`, null, "indexability");
    }
    if (basePage.wordCount >= 200 && page.wordCount < basePage.wordCount * 0.5) {
      add(kind === "search" ? "P2" : "P3", kind === "search" ? "docs/05" : "docs/10", "/", `The ${name} user agent gets ${page.wordCount} words of HTML; a browser gets ${basePage.wordCount}. Content parity is the requirement: a reduced page for crawlers is dynamic rendering at best and cloaking at worst.`, { words: page.wordCount, browserWords: basePage.wordCount }, kind === "search" ? "rendering" : "geo");
    }
  }
  // One finding per kind of refusal, not one per crawler: a WAF that refuses
  // every bot user agent is one decision.
  if (refusedSearch.length) {
    add("P2", "docs/12", "/", `The homepage refuses the search-engine user agent(s) ${refusedSearch.join(", ")} while a browser gets 200. Many WAFs refuse a crawler user agent coming from an IP that is not the crawler's (spoof protection), which is correct — but if the real crawler is refused too, the site drops out of that engine. Confirm in each engine's URL inspection tool and crawl stats; a refusal of the verified crawler is a P1.`, { refused: refusedSearch }, "indexability");
  }
  for (const [list, severity, what] of [[refusedAi, "P2", "AI search and user-triggered"], [refusedTraining, "P3", "AI training"]]) {
    if (!list.length) continue;
    add(severity, "docs/10", "/", `robots.txt allows the ${what} crawler(s) ${list.join(", ")}, but the server refuses their user agents while a browser gets 200. The edge and robots.txt disagree: an AI-bot block in the CDN or WAF (e.g. Cloudflare's AI crawler controls) overrides the policy robots.txt states. Make the two say the same thing.`, { refused: list }, "geo");
  }
  return { baseStatus: base.status, baseChallenged: isChallenge(base), live };
}

async function checkRobots() {
  const url = `${ORIGIN}/robots.txt`;
  const empty = { text: "", sitemaps: [], groups: [], matrix: [], google: { rules: [] }, aiPolicy: false, contentSignal: null };
  // Redirects are followed by hand: Google follows at least 5 hops and then
  // treats robots.txt as a 404 — no restrictions (docs/12). Letting fetch follow
  // up to 20 would turn a redirect loop into a "network error", which means the
  // opposite: crawling stops.
  let res = await get(url);
  let target = url;
  for (let hop = 0; hop < 5 && res.status >= 300 && res.status < 400 && res.location; hop++) {
    target = absUrl(res.location, target);
    if (!target) {
      res = { ...res, location: null }; // unusable Location: reported below as a non-200 answer
      break;
    }
    res = await get(target);
  }
  if (res.status >= 300 && res.status < 400 && res.location) {
    add("P2", "docs/12", "/robots.txt", "robots.txt still redirects after 5 hops (a loop or a long chain). Google stops following and treats it as a 404: no robots.txt, so every rule you think you have is being ignored.", { status: res.status, location: res.location });
    return { ...empty, unreachable: false, status: res.status };
  }

  if (res.status !== 200) {
    // 4xx means "no rules", which is permissive rather than broken. 5xx — and
    // 429, which Google treats as a server error, not a client one — stops
    // Googlebot crawling the site entirely for the first ~12 hours.
    const serverError = res.status >= 500 || res.status === 0 || res.status === 429;
    add(
      serverError ? "P1" : "P2",
      "docs/12",
      "/robots.txt",
      serverError
        ? res.status
          ? `robots.txt returned ${res.status}. Google treats this as a server error${res.status === 429 ? " (429 is the one 4xx it does)" : ""}: crawling of the whole site stops while it retries, and a site with no cached copy stays uncrawled.`
          : "robots.txt did not answer (timeout, DNS or connection error). Google generally stops crawling the whole site until it does, without falling back to a cached copy."
        : res.status >= 400
          ? `robots.txt returned ${res.status}. Google treats a 4xx as "no robots.txt", so every rule you think you have is being ignored.`
          : `robots.txt returned ${res.status}, not 200, so it carries no rules: every rule you think you have is being ignored. Serve it with 200.`,
      { status: res.status },
    );
    return { ...empty, unreachable: serverError, status: res.status };
  }

  const text = res.body;
  const bytes = Buffer.byteLength(text, "utf8");

  if (/<html|<!doctype/i.test(text.slice(0, 500))) {
    add("P2", "docs/12", "/robots.txt", "robots.txt is an HTML page (usually an SPA fallback route). Crawlers find no valid rules in it, so none of your intended rules apply.", null);
  }
  if (bytes > 500 * 1024) {
    add("P2", "docs/12", "/robots.txt", `robots.txt is ${Math.round(bytes / 1024)} KiB; Google stops processing after 500 KiB.`, { bytes });
  }

  const sitemaps = [...text.matchAll(/^\s*Sitemap:\s*(\S+)/gim)].map((m) => m[1]);
  if (sitemaps.length === 0) {
    add("P3", "docs/06", "/robots.txt", "No `Sitemap:` line in robots.txt. It is the one discovery hint every engine reads without being asked.", null);
  }
  for (const s of sitemaps) {
    if (!/^https?:\/\//i.test(s)) {
      add("P2", "docs/06", "/robots.txt", `Sitemap line "${s}" is not an absolute URL; relative sitemap references are ignored.`, null);
    }
  }

  if (!/<html|<!doctype/i.test(text.slice(0, 500))) lintRobots(text);
  const groups = parseRobotsGroups(text);
  const contentSignal = (text.match(/^\s*Content-Signal\s*:\s*(.+)$/im) || [])[1]?.trim() ?? null;

  const matrix = CRAWLERS.map((c) => {
    const resolved = rulesFor(groups, c.tokens, c.fallbacks);
    return {
      ...c,
      via: resolved.via,
      explicit: resolved.via != null && resolved.via !== "*" && !(c.fallbacks || []).includes(resolved.via),
      allowedRoot: isAllowed(resolved, "/"),
      // Bing applies a Crawl-delay from the default group even when a bingbot
      // group exists (docs/18); every other engine reads only its own group.
      crawlDelay: resolved.crawlDelay ?? (c.crawlDelayFromDefault ? rulesFor(groups, ["*"]).crawlDelay : null),
      resolved,
    };
  });
  const google = matrix[0].resolved;

  for (const c of matrix.filter((m) => m.kind === "search" && !m.allowedRoot)) {
    if (c.name === "Googlebot") {
      add("P1", "docs/12", "/robots.txt", `robots.txt blocks Googlebot from the homepage (via \`User-agent: ${c.via}\`). If this is production, Google — and Brave, which follows Googlebot rules — cannot crawl the site.`, null);
    } else if (c.name === "Bingbot") {
      add("P1", "docs/18", "/robots.txt", `robots.txt blocks Bingbot from the homepage (via \`User-agent: ${c.via}\`). That removes the site from Bing and from everything built on Bing's index: DuckDuckGo and Yahoo results, Copilot answers.`, null);
    } else {
      add("P3", "docs/18", "/robots.txt", `robots.txt blocks ${c.name} (${c.engine}) from the homepage. Fine if deliberate — make sure it is.`, null);
    }
  }

  // Bing honours Crawl-delay (Google ignores it). A large value quietly caps how
  // much of a big site Bing can ever see: 10s is at most 8,640 URLs a day.
  const bing = matrix.find((m) => m.name === "Bingbot");
  if (bing.crawlDelay && bing.crawlDelay >= 10) {
    add("P3", "docs/18", "/robots.txt", `Crawl-delay: ${bing.crawlDelay} applies to Bingbot. Google ignores it; Bing obeys it — that is at most ${Math.floor(86400 / bing.crawlDelay).toLocaleString("en")} URLs a day. Prefer Bing Webmaster Tools' crawl control.`, null);
  }

  // Any way of stating it counts: per-bot groups, the machine-readable
  // `Content-Signal:` declaration (contentsignals.org), or the shared IETF AIPREF
  // training token `User-agent: __usage_ai-training` (docs/10). A site that has
  // decided is a site that has decided.
  const aipref = groups.some((g) => g.agents.includes("__usage_ai-training"));
  const aiPolicy = matrix.some((m) => m.kind.startsWith("ai") && m.explicit) || Boolean(contentSignal) || aipref;
  if (!aiPolicy) {
    add("P3", "docs/10", "/robots.txt", "robots.txt takes no explicit position on AI crawlers. Training, AI-search and user-triggered fetching are three different decisions; defaulting silently is not one of them.", null, "geo");
  }

  return { text, sitemaps, groups, matrix, google, aiPolicy, contentSignal };
}

async function collectSitemapUrls(sitemapUrls) {
  const seen = new Set();
  const urls = [];
  // Each entry remembers the index that listed it: Google reads a sitemap
  // index one level deep, so an index found inside an index is a finding.
  const queue = sitemapUrls.map((url) => ({ url, parent: null }));
  let filesRead = 0;

  while (queue.length && filesRead < 25) {
    const { url: sm, parent } = queue.shift();
    if (seen.has(sm)) continue;
    seen.add(sm);
    filesRead++;

    const res = await get(sm, { redirect: "follow", binary: true });
    if (res.status !== 200) {
      add("P2", "docs/06", sm, `Sitemap returned ${res.status}. A sitemap referenced but not served is a discovery hole.`, { status: res.status });
      continue;
    }
    const isIndex = /<sitemapindex/i.test(res.body);
    const isUrlset = /<urlset/i.test(res.body);
    const locs = [...res.body.matchAll(/<loc>\s*([\s\S]*?)\s*<\/loc>/gi)].map((m) => decode(m[1]));

    // An HTML page of links is navigation, not a sitemap Google reads, and
    // Search Console will not accept one. (A plain-text sitemap has no tags.)
    if (!isIndex && !isUrlset && /<html[\s>]|<!doctype html/i.test(res.body)) {
      add("P2", "docs/06", sm, "This sitemap URL serves an HTML page. Google reads XML, RSS/Atom and plain-text sitemaps; an HTML sitemap cannot be submitted in Search Console.", null);
      continue;
    }
    // Curly quotes in the XML's own markup (`xmlns=“…”`) are a parse error,
    // usually from a file edited in a word processor.
    if ((isIndex || isUrlset) && /<[^>]*[\u201C\u201D\u2018\u2019][^>]*>/.test(res.body.slice(0, 4096))) {
      add("P2", "docs/06", sm, "The sitemap's XML markup uses curly quotes (“ ” or ‘ ’) where straight quotes belong. That is an XML parsing error; the file may not be read at all.", null);
    }

    if (isIndex) {
      if (parent) {
        add("P2", "docs/06", sm, `A sitemap index listed inside another sitemap index (${parent}). Google does not support nested sitemap indexes: list the child sitemaps in one index, or submit this index directly.`, { parent });
      }
      queue.push(...locs.map((url) => ({ url, parent: sm })));
      continue;
    }

    if (locs.length > 50000) {
      add("P2", "docs/06", sm, `Sitemap holds ${locs.length} URLs; the protocol limit is 50,000 per file. Everything past the limit is ignored.`, { count: locs.length });
    }
    if (/<priority>|<changefreq>/i.test(res.body)) {
      add("P3", "docs/06", sm, "`<priority>` / `<changefreq>` are ignored by Google. They only make the file bigger.", null);
    }

    const lastmods = [...res.body.matchAll(/<lastmod>\s*([\s\S]*?)\s*<\/lastmod>/gi)].map((m) => m[1].trim());
    const badFormat = lastmods.filter((d) => !/^\d{4}-\d{2}-\d{2}([T ]|$)/.test(d));
    if (badFormat.length) {
      add("P3", "docs/06", sm, `${badFormat.length} \`<lastmod>\` values are not W3C datetimes (e.g. "${badFormat[0]}").`, null);
    }
    // A time without a zone offset makes the whole value invalid to Google.
    const noZone = lastmods.filter((d) => /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(d) && !/(Z|[+-]\d{2}:?\d{2})$/i.test(d));
    if (noZone.length) {
      add("P3", "docs/06", sm, `${noZone.length} \`<lastmod>\` values carry a time but no time zone offset (e.g. "${noZone[0]}"). Google treats such a date as invalid: add the offset (\`+00:00\`, \`Z\`) or give the date alone.`, null);
    }
    // Every lastmod identical and equal to today is the signature of a build
    // stamping the whole catalogue, which makes the signal worthless.
    if (lastmods.length > 20) {
      const unique = new Set(lastmods.map((d) => d.slice(0, 10)));
      if (unique.size === 1) {
        add("P3", "docs/06", sm, `All ${lastmods.length} entries share one \`lastmod\` date (${[...unique][0]}). A lastmod that moves on deploy rather than on edit gets discounted entirely.`, null);
      }
    }

    urls.push(...locs);
  }

  const unique = new Set(urls);
  if (unique.size < urls.length) {
    add("P3", "docs/06", "/sitemap.xml", `${urls.length - unique.size} URL(s) are listed more than once across the sitemaps read. Each URL belongs in the sitemap once.`, null);
  }
  return [...unique];
}

async function checkHostConsolidation() {
  const url = new URL(ORIGIN);
  // Localhost, bare IPs and explicit ports have no www/http twin worth probing,
  // and probing one would report the dev server as a duplicate of itself.
  if (/^(localhost|\d+\.\d+\.\d+\.\d+|\[.*\])$/i.test(url.hostname) || url.port) return;

  const isWww = url.hostname.startsWith("www.");
  const other = isWww
    ? `${url.protocol}//${url.hostname.slice(4)}/`
    : `${url.protocol}//www.${url.hostname}/`;

  const [httpRes, otherRes, selfRes] = await Promise.all([
    url.protocol === "https:" ? get(`http://${url.hostname}/`) : Promise.resolve({ status: 0 }),
    get(other),
    get(`${ORIGIN}/`),
  ]);

  // Audited the non-canonical host? Then the twin answering 200 is the point,
  // not a duplicate: say which origin to audit instead (docs/01).
  const selfLocation = selfRes.status >= 300 && selfRes.status < 400 && selfRes.location ? absUrl(selfRes.location, `${ORIGIN}/`) : null;
  const selfTarget = selfLocation ? new URL(selfLocation) : null;
  const selfMovesHost = selfTarget && selfTarget.hostname !== url.hostname;
  if (selfMovesHost) {
    add("P3", "docs/01", "/", `${ORIGIN}/ redirects to ${selfTarget.origin}. This run audited the non-canonical host; re-run with --url ${selfTarget.origin} for a full audit.`, { location: selfTarget.toString() });
  }

  // Each hop is another crawl request and another chance to lose signals.
  for (const start of [url.protocol === "https:" ? `http://${url.hostname}/` : null, other].filter(Boolean)) {
    const hops = await redirectChain(start);
    if (hops.length > 2 && hops.at(-1).status === 200) {
      add("P3", "docs/01", start, `${start} takes ${hops.length - 1} redirects to reach the page (${hops.map((h) => new URL(h.url).host + (h.status >= 300 && h.status < 400 ? ` ${h.status}` : "")).join(" → ")}). Redirect straight to the final URL.`, { chain: hops.map((h) => `${h.status} ${h.url}`) });
    }
  }

  if (url.protocol === "http:") {
    const httpsRes = await get(`https://${url.hostname}/`);
    add(
      "P2",
      "docs/01",
      "http://",
      httpsRes.status
        ? "The audited origin is http:// although HTTPS answers. Every public page should be served — and canonicalised — over HTTPS."
        : "The site does not answer over HTTPS. HTTPS is a confirmed ranking signal and there is no case for an HTTP-only public site.",
      null,
    );
  }

  if (httpRes.status === 200) {
    add("P2", "docs/01", "http://", "The http:// origin serves 200 instead of redirecting. Both protocols are then independently crawlable duplicates.", null);
  } else if (httpRes.status && httpRes.status !== 301 && httpRes.status !== 308 && httpRes.status < 400) {
    add("P3", "docs/01", "http://", `http:// answers ${httpRes.status}; a permanent move should be 301 (or 308).`, { status: httpRes.status });
  }

  if (otherRes.status === 200 && !selfMovesHost) {
    add("P2", "docs/01", other, `Both ${url.hostname} and its ${isWww ? "bare" : "www"} counterpart serve 200. Pick one canonical host and 301 the other.`, null);
  }
}

/** Follows a redirect chain by hand, at most six hops, so each hop is visible. */
async function redirectChain(start) {
  const hops = [];
  let current = start;
  for (let i = 0; i < 6 && current; i++) {
    const res = await get(current);
    hops.push({ url: current, status: res.status });
    if (!(res.status >= 300 && res.status < 400 && res.location)) break;
    current = absUrl(res.location, current);
  }
  return hops;
}

/** Soft 404 detection. A template that answers 200 for a URL that cannot exist
 *  is invisible in a browser and costs the whole template its indexing. */
async function checkNotFound(paths) {
  for (const path of paths) {
    const probe = `${ORIGIN}${path.replace(/\/$/, "")}/seo-audit-nonexistent-${Date.now().toString(36)}`;
    const res = await get(probe, { redirect: "follow" });
    if (res.status === 200) {
      const parsed = parsePage(res.body);
      const saysNoindex = /noindex/i.test(parsed.robots || "");
      add(
        saysNoindex ? "P3" : "P1",
        "docs/13",
        probe,
        saysNoindex
          ? "Missing page answers 200 with noindex. Better than a plain soft 404, but a real 404 status is what stops it consuming crawl budget."
          : "Missing page answers 200 — a soft 404. Google drops the URL and, over time, discounts the template. Check for a `loading.tsx`/Suspense boundary above the segment that turns the refusal into a 200 shell.",
        { status: res.status, title: parsed.title },
        "rendering",
      );
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Page-level checks
// ─────────────────────────────────────────────────────────────────────────────


/**
 * X-Robots-Tag, read the way Google reads it: a directive list that may be
 * scoped to one crawler (`googlebot: noindex`) and stays scoped until the next
 * crawler name. `unavailable_after: <date>` also has a colon and is not a name,
 * and neither are Bing's AI preferences (`ai-training:disallow`).
 */
const SCOPED_DIRECTIVES = /^(unavailable_after|max-snippet|max-image-preview|max-video-preview|ai-training|ai-grounding)$/i;
function parseXRobots(header = "") {
  const scopes = { "*": new Set() };
  let bot = "*";
  for (const token of header.split(",").map((t) => t.trim()).filter(Boolean)) {
    const m = token.match(/^([a-z][\w-]*)\s*:\s*(.*)$/i);
    let directive = token;
    if (m && !SCOPED_DIRECTIVES.test(m[1])) {
      bot = m[1].toLowerCase();
      directive = m[2];
    }
    (scopes[bot] ||= new Set()).add(directive.toLowerCase());
  }
  return scopes;
}

/** Directives that apply to one crawler, from meta tags and the header together. */
function directivesFor(bot, page, header) {
  const xr = parseXRobots(header);
  const list = [
    ...(page.robots || "").split(","),
    ...(page[bot] || "").split(","),
    ...xr["*"],
    ...(xr[bot] || []),
  ]
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean);
  const has = (d) => list.some((x) => x === d || x.startsWith(`${d}:`));
  return {
    list,
    noindex: has("noindex") || has("none"),
    nosnippet: has("nosnippet") || list.some((x) => /^max-snippet\s*:\s*0$/.test(x)),
    noarchive: has("noarchive") || has("nocache"),
    // Bing's AI preferences (from 1 Feb 2027): `ai-grounding:disallow` keeps
    // the page out of AI answers, `disallowextended` out of third-party ones.
    aiGrounding: list.find((x) => /^ai-grounding\s*:/.test(x))?.split(":")[1].trim() || null,
    aiTraining: list.some((x) => /^ai-training\s*:\s*disallow$/.test(x)),
  };
}

const isRoot = (u) => new URL(u).pathname === "/";

/** Cloudflare, Akamai, Imperva, DataDome and friends answer an unrecognised
 *  client with a challenge page rather than the content. */
const challenged = [];
const rateLimitedPages = [];
function isChallenge(res) {
  if (![403, 429, 503].includes(res.status)) return false;
  return (
    Boolean(res.headers["cf-mitigated"]) ||
    /<title>\s*(Just a moment|Attention Required|Access denied|Pardon Our Interruption)/i.test(res.body) ||
    /_Incapsula_Resource|captcha-delivery\.com|challenge-platform|px-captcha/i.test(res.body)
  );
}

async function auditPage(url, _index, hops = 0) {
  const res = await get(url, { redirect: "manual" });
  const where = new URL(url).pathname;

  if (res.status >= 300 && res.status < 400) {
    const target = res.location ? new URL(res.location, url).toString() : null;
    // The homepage redirecting to a locale or a canonical host is normal. Follow
    // it so the real homepage still gets audited, rather than silently dropping it.
    if (isRoot(url) && target && sameOrigin(target) && hops < 5) {
      if (res.status === 302 || res.status === 307) {
        add("P3", "docs/01", where, `The homepage answers ${res.status} (temporary) to ${new URL(target).pathname}. A redirect that is not temporary should be 301/308.`, null);
      }
      return auditPage(target, _index, hops + 1);
    }
    if (fromSitemap.has(normalize(url))) {
      add("P2", "docs/13", where, `Listed in the sitemap but redirects (${res.status}) to ${target ?? "nowhere"}. Sitemaps should list final, canonical URLs only — "Page with redirect" in Search Console.`, { status: res.status, location: target });
    }
    return { url, status: res.status, redirectsTo: target, page: null };
  }
  if (isChallenge(res)) {
    // A WAF challenge served to this tool says nothing about what Googlebot
    // gets from Google's verified IPs. Record it once, site-wide, and do not
    // score a page we were never shown.
    challenged.push(where);
    return { url, status: res.status, page: null, challenged: true };
  }
  if (res.status === 429) {
    // Still rate-limited after backing off: that is the server limiting this
    // tool, not a verdict on the page. Recorded once, site-wide, unscored.
    rateLimitedPages.push(where);
    return { url, status: res.status, page: null, rateLimited: true };
  }
  if (res.status !== 200) {
    add("P1", "docs/13", where, `${fromSitemap.has(normalize(url)) ? "Listed in the sitemap but returned" : "Returned"} ${res.status || "no response"}.`, { status: res.status });
    return { url, status: res.status, page: null };
  }
  if (!/text\/html|application\/xhtml/i.test(res.headers["content-type"] || "")) {
    return { url, status: res.status, page: null, skipped: "not html" };
  }

  const page = parsePage(res.body);
  const xRobots = res.headers["x-robots-tag"] || "";
  // A canonical can also arrive as an HTTP header: `Link: <url>; rel="canonical"`.
  const headerCanonical = (res.headers.link || "").split(/,(?=\s*<)/).map((part) => part.match(/<([^>]+)>\s*;[^,]*\brel\s*=\s*"?canonical"?/i)).find(Boolean)?.[1] ?? null;
  const headerAbs = headerCanonical && absUrl(headerCanonical, url);
  if (headerAbs && page.canonical && absUrl(page.canonical, url) && normalize(headerAbs) !== normalize(absUrl(page.canonical, url))) {
    add("P2", "docs/13", where, `The HTTP \`Link\` header names canonical ${headerCanonical}; the HTML names ${page.canonical}. With conflicting canonicals Google may ignore all of them.`, { header: headerCanonical, html: page.canonical });
  }
  if (headerAbs && !page.canonical) {
    page.canonical = headerAbs;
    page.canonicalCount = 1;
  }
  const forGoogle = directivesFor("googlebot", page, xRobots);
  const forBing = directivesFor("bingbot", page, xRobots);

  // ── Indexability ──────────────────────────────────────────────────────────
  if (robotsTxt.groups.length && !isAllowed(robotsTxt.google, pathOf(url))) {
    add("P1", "docs/12", where, "robots.txt disallows this URL for Googlebot, yet it is in the sitemap. Blocked URLs cannot be crawled, and a `noindex` on them is never seen — pick one signal.", null);
  }
  if (forGoogle.noindex) {
    add("P1", "docs/01", where, `Page is \`noindex\` for Google (${xRobots && /noindex|none/i.test(xRobots) ? "X-Robots-Tag header" : "robots meta"}). If this is production and the page is meant to rank, this alone keeps it out of the index.`, { robots: page.robots, xRobotsTag: xRobots || undefined });
  } else if (forBing.noindex) {
    add("P2", "docs/18", where, "Page is `noindex` for Bing only. It disappears from Bing, DuckDuckGo, Yahoo and Copilot while ranking in Google — confirm that is intended.", { bingbot: page.bingbot, xRobotsTag: xRobots || undefined });
  }
  if (!page.canonical) {
    add("P2", "docs/01", where, "No `rel=canonical`. Without one, Google picks a canonical from the duplicate cluster itself — and it may not pick this URL.", null);
  } else {
    if (page.canonicalCount > 1) {
      add("P2", "docs/13", where, `${page.canonicalCount} different canonical URLs on one page. With conflicting canonicals Google may ignore all of them.`, null);
    }
    if (!/^https?:\/\//i.test(page.canonical)) {
      add("P2", "docs/01", where, `Canonical "${page.canonical}" is relative. Use an absolute URL including the protocol.`, null);
    }
    if (normalize(page.canonical) !== normalize(url)) {
      const canonicalAbs = absUrl(page.canonical, url);
      if (!canonicalAbs) {
        add("P2", "docs/01", where, `Canonical "${page.canonical}" is not a valid URL, so Google ignores it.`, { canonical: page.canonical });
      } else if (!isRoot(url) && normalize(canonicalAbs) === normalize(`${ORIGIN}/`)) {
        add("P2", "docs/13", where, "The canonical points to the homepage. A canonical names the preferred version of the *same* content; pointing every page at the homepage (a common template bug) asks Google to drop this page.", { canonical: page.canonical });
      } else if (fromSitemap.has(normalize(url))) {
        add("P2", "docs/06", where, `Listed in the sitemap, but its canonical points to ${page.canonical}. A sitemap lists canonical URLs only; listing the duplicate sends Google two answers to "which URL is this?" (docs/13).`, { canonical: page.canonical });
      } else {
        add("P3", "docs/01", where, `Canonical points elsewhere (${page.canonical}). Intentional for a variant; a bug if this page should stand on its own.`, { canonical: page.canonical });
      }
    }
  }

  // ── Transport ─────────────────────────────────────────────────────────────
  // Google's crawlers accept gzip, deflate and Brotli (docs/12); an
  // uncompressed HTML response costs crawl capacity on every fetch.
  if (!res.headers["content-encoding"] && Buffer.byteLength(res.body) > 10 * 1024) {
    add("P3", "docs/12", where, `HTML is served uncompressed (${Math.round(Buffer.byteLength(res.body) / 1024)} KiB, no Content-Encoding). Google's crawlers accept gzip, deflate and Brotli; compression is free crawl capacity.`, null, "rendering");
  }
  // Mixed content: on an HTTPS page, browsers — and Google's Chrome-based
  // renderer — block http:// scripts, styles and frames outright (docs/05).
  if (url.startsWith("https:")) {
    const html = res.body.replace(/<!--[\s\S]*?-->/g, "");
    const active = [
      ...html.matchAll(/<(?:script|iframe|embed|object)\b[^>]*?\s(?:src|data)\s*=\s*["']?(http:\/\/[^"'\s>]+)/gi),
      ...[...html.matchAll(/<link\b[^>]*>/gi)]
        .filter((m) => /\brel\s*=\s*["']?[^"'>]*\b(stylesheet|preload|modulepreload)\b/i.test(m[0]))
        .map((m) => m[0].match(/\bhref\s*=\s*["']?(http:\/\/[^"'\s>]+)/i))
        .filter(Boolean),
    ].map((m) => m[1]);
    const passive = [...html.matchAll(/<(?:img|source|video|audio)\b[^>]*?\s(?:src|srcset|poster)\s*=\s*["']?(http:\/\/[^"'\s>,]+)/gi)].map((m) => m[1]);
    if (active.length) {
      add("P2", "docs/05", where, `${active.length} script/stylesheet/frame URL(s) load over http:// on this HTTPS page (e.g. ${active[0]}). Browsers and Google's renderer block active mixed content, so whatever they provide never runs.`, { urls: active.slice(0, 5) }, "rendering");
    }
    if (passive.length) {
      add("P3", "docs/05", where, `${passive.length} image/media URL(s) use http:// on this HTTPS page (e.g. ${passive[0]}). Browsers upgrade or block them; serve them over HTTPS.`, { urls: passive.slice(0, 5) }, "images");
    }
  }

  // ── Metadata ──────────────────────────────────────────────────────────────
  if (page.streamedMetadata) {
    add(
      "P3",
      "docs/05",
      where,
      "`<title>` is emitted after `</head>`, so the framework is streaming metadata. Browsers and Googlebot hoist it, but a bot that stops reading at `</head>` — which many AI crawlers do — sees an untitled page. In Next.js, widening `htmlLimitedBots` makes metadata blocking for every bot.",
      null,
      "rendering",
    );
  }
  if (!page.title) {
    add("P2", "docs/01", where, "No `<title>`.", null, "metadata");
  } else if (page.title.length > 70) {
    add("P3", "docs/01", where, `Title is ${page.title.length} characters; the title link is truncated to the device width (~60 is the practical target).`, { title: page.title }, "metadata");
  }
  if (!page.description) {
    add("P3", "docs/01", where, "No meta description. Google will write the snippet from the page — acceptable, but you have given up the choice.", null, "metadata");
  } else if (page.description.length > 200) {
    add("P3", "docs/01", where, `Meta description is ${page.description.length} characters and will be cut.`, null, "metadata");
  }
  if (!page.og.title || !page.og.image) {
    add("P3", "docs/01", where, "Incomplete Open Graph (missing og:title or og:image). Not a ranking factor; it is the whole preview on every share surface.", null, "metadata");
  }
  if (!page.lang) {
    add("P3", "docs/18", where, "No `<html lang>`. Google detects language from the content, but Bing reads `lang` / `content-language` as a language signal, and screen readers need it.", null, "i18n");
  }

  // ── Mobile ────────────────────────────────────────────────────────────────
  if (!page.viewport) {
    add("P3", "docs/05", where, "No `<meta name=\"viewport\">`. Indexing is mobile-first; without a viewport the mobile render is a shrunken desktop page.", null, "rendering");
  }

  // ── Snippet and AI-answer controls ────────────────────────────────────────
  if (forGoogle.nosnippet && !forGoogle.noindex) {
    add("P3", "docs/10", where, "`nosnippet` (or `max-snippet:0`) is set. Google applies it to AI Overviews and AI Mode too, so this page cannot be quoted in AI answers. Deliberate?", { directives: forGoogle.list }, "geo");
  }
  if (forBing.noarchive && !forBing.noindex) {
    add(
      "P3",
      "docs/18",
      where,
      "`noarchive`/`nocache` is set. Bing uses these to limit or exclude the page from Copilot answers, but after 1 Mar 2027 it no longer reads them as AI training or grounding preferences." +
        (forBing.aiGrounding || forBing.aiTraining
          ? " The page already states Bing's new `ai-training`/`ai-grounding` preferences; check they say what `noarchive`/`nocache` meant."
          : " To keep the choice, state it with `<meta name=\"bingbot\" content=\"ai-grounding:disallow\">` and/or `ai-training:disallow`. Deliberate?"),
      { directives: forBing.list },
      "geo",
    );
  }
  if (forBing.aiGrounding === "disallow" && !forBing.noindex) {
    add("P3", "docs/18", where, "`ai-grounding:disallow` is set for Bing: from 1 Feb 2027 the page stays in Bing's results but is kept out of the AI answers grounded on Bing (Copilot, Bing's AI features and the grounding Microsoft provides to others). Deliberate? `ai-grounding:disallowextended` excludes only the third-party grounding.", { directives: forBing.list }, "geo");
  }

  // ── Structure ─────────────────────────────────────────────────────────────
  const h1s = page.headings.filter((h) => h.level === 1);
  if (h1s.length === 0) {
    add("P3", "docs/04", where, "No `<h1>`.", null, "links");
  } else if (h1s.length > 1) {
    add("P3", "docs/04", where, `${h1s.length} `+"`<h1>`"+` elements. One page, one main heading.`, { headings: h1s.map((h) => h.text) }, "links");
  }
  for (let i = 1; i < page.headings.length; i++) {
    if (page.headings[i].level - page.headings[i - 1].level > 1) {
      add("P3", "docs/04", where, `Heading level jumps from h${page.headings[i - 1].level} to h${page.headings[i].level} ("${page.headings[i].text}"). Headings are structure, not type size.`, null, "links");
      break;
    }
  }

  // ── Rendering vs thin content ─────────────────────────────────────────────
  //
  // A low word count means one of two different things, with different fixes,
  // and conflating them produces a page of noise on any site whose entity pages
  // are simply small.
  //
  // A client-rendered shell has chrome and nothing else: whatever the page is
  // *about* — the name in its <h1> — is absent from the raw HTML entirely,
  // because it arrives with the JavaScript. Most AI crawlers never run
  // JavaScript, so for them the page has no subject at all. That is a rendering
  // bug (docs/05).
  //
  // A server-rendered page that happens to be short is a content question
  // (docs/14), not a rendering one. It is worth noting and it is not the same
  // finding.
  const subject = (h1s[0]?.text || page.title || "").split(/\s+[|·—–-]\s+/)[0].trim();

  if (page.wordCount < 200 && page.subjectRendered === false) {
    add("P2", "docs/05", where, `The raw HTML does not contain this page's own subject ("${subject.slice(0, 40)}") — only ${page.wordCount} words, all of it site chrome. The content arrives with JavaScript, and most AI crawlers never run any.`, { sample: page.textSample.slice(0, 160) }, "rendering");
  } else if (page.wordCount < 120) {
    add("P3", "docs/14", where, `Only ${page.wordCount} words of server-rendered content. Rendering is fine; there is simply not much here, which is the kind of page an index threshold is for.`, { words: page.wordCount }, "rendering");
  }

  // ── Render-critical assets blocked for Googlebot ──────────────────────────
  if (robotsTxt.groups.length) {
    const blocked = [
      ...new Set(
        page.assets
          .map((a) => {
            try {
              return new URL(a, url);
            } catch {
              return null;
            }
          })
          .filter((a) => a && a.origin === ORIGIN && !isAllowed(robotsTxt.google, a.pathname + a.search))
          .map((a) => a.pathname),
      ),
    ];
    if (blocked.length) {
      add("P1", "docs/05", where, `robots.txt blocks ${blocked.length} script/stylesheet file(s) this page needs (e.g. \`${blocked[0]}\`). Google renders without them — blocked CSS/JS can produce an empty or broken rendered page.`, { blocked: blocked.slice(0, 5) }, "rendering");
    }
  }

  // ── Images ────────────────────────────────────────────────────────────────
  const noAlt = page.images.filter((i) => !i.hasAltAttribute);
  const noDims = page.images.filter((i) => (!i.width || !i.height) && !i.cssSized);
  if (noAlt.length) {
    add("P3", "docs/07", where, `${noAlt.length}/${page.images.length} images have no \`alt\` attribute (decorative images still need \`alt=""\`).`, null, "images");
  }
  if (noDims.length) {
    add("P3", "docs/07", where, `${noDims.length}/${page.images.length} images have neither width/height nor a CSS-reserved box. Unreserved space is the single most common cause of layout shift.`, null, "images");
  }
  const lazyFirst = page.images[0];
  if (lazyFirst && /lazy/i.test(lazyFirst.loading || "") && page.images.length > 0 && isRoot(url)) {
    add("P3", "docs/05", where, "The first image on the homepage is `loading=\"lazy\"`. If it is the LCP element, lazy-loading it delays LCP — make it eager with `fetchpriority=\"high\"`.", { src: lazyFirst.src }, "images");
  }

  // ── Structured data ───────────────────────────────────────────────────────
  const jsonLd = [];
  for (const raw of page.jsonLdRaw) {
    try {
      jsonLd.push(JSON.parse(raw));
    } catch (error) {
      add("P2", "docs/08", where, `A JSON-LD block does not parse (${String(error).slice(0, 80)}). Invalid markup is markup Google discards silently.`, null, "structured");
    }
  }
  if (jsonLd.length === 0) {
    add("P3", "docs/08", where, "No JSON-LD. Structured data does not raise rankings, but it is how the entities on the page are stated unambiguously.", null, "structured");
  }
  const nodes = jsonLd.flatMap(flattenGraph);
  const typesOf = (n) => [].concat(n["@type"] || []).map(String);
  for (const node of nodes) {
    const types = typesOf(node);
    if (!types.length) {
      add("P3", "docs/08", where, "A JSON-LD node has no `@type`.", null, "structured");
    }
    const rating = node.aggregateRating;
    if (rating) {
      const count = Number(rating.ratingCount ?? rating.reviewCount ?? 0);
      if (!count) {
        add("P2", "docs/08", where, "`aggregateRating` is emitted with no rating count. Marking up a score that does not exist is the exact behaviour that draws a manual action.", { rating }, "structured");
      }
      if (rating.ratingValue == null) {
        add("P2", "docs/08", where, "`aggregateRating` has no `ratingValue`.", null, "structured");
      }
    }
    if (types.includes("Product") && !node.offers && !node.review && !node.aggregateRating) {
      add("P2", "docs/08", where, "`Product` has none of `offers`, `review` or `aggregateRating`. Google requires at least one before the markup is eligible for anything.", null, "structured");
    }
    if (types.includes("BreadcrumbList") && !(Array.isArray(node.itemListElement) && node.itemListElement.length)) {
      add("P2", "docs/08", where, "`BreadcrumbList` has no `itemListElement`. An empty breadcrumb is invalid markup.", null, "structured");
    }
  }

  // ── Links ─────────────────────────────────────────────────────────────────
  const internal = page.anchors.filter((a) => sameOrigin(a.href) && !/^(javascript|mailto|tel):/i.test(a.href));
  if (internal.length === 0) {
    add("P2", "docs/04", where, "No crawlable internal `<a href>` links. Router `onClick` handlers do not build a link graph.", null, "links");
  }
  if (page.jsOnlyLinks) {
    add("P3", "docs/04", where, `${page.jsOnlyLinks} \`<a>\` element(s) navigate by script (\`onclick\` with no real \`href\`, or \`href="javascript:…"\`). Crawlers follow only resolvable \`href\`s, so wherever these lead is not linked.`, null, "links");
  }
  if (page.genericAnchors.length) {
    add("P3", "docs/04", where, `${page.genericAnchors.length} link(s) with non-descriptive text ("${page.genericAnchors[0]}"). Anchor text is how Google learns what the target is about; describe the destination.`, { examples: [...new Set(page.genericAnchors)].slice(0, 5) }, "links");
  }

  return {
    url,
    status: 200,
    page,
    nodes,
    xRobots,
    headersMs: res.headersMs,
    internal: internal.map((a) => normalize(new URL(a.href, url).toString())),
    // Kept as written: normalising drops a trailing slash, and fetching the
    // normalised form would report a redirect the site never serves.
    internalRaw: internal.map((a) => {
      const u = new URL(a.href, url);
      u.hash = "";
      return u.toString();
    }),
  };
}

/**
 * A canonical is a hint that only counts when its target is itself a clean,
 * indexable 200. Pointing it at a redirect, an error or a noindexed page tells
 * Google two contradictory things, and Google then picks for you (docs/13).
 */
async function checkCanonicalTargets(results) {
  const targets = new Map();
  for (const r of results) {
    if (!r.page?.canonical) continue;
    let target;
    try {
      target = new URL(r.page.canonical, r.url).toString();
    } catch {
      continue;
    }
    if (normalize(target) === normalize(r.url)) continue;
    const list = targets.get(target) || [];
    list.push(new URL(r.url).pathname);
    targets.set(target, list);
  }
  const fetched = new Map(results.filter((r) => r.page).map((r) => [normalize(r.url), r]));

  await pool([...targets.keys()], async (target) => {
    const sources = targets.get(target);
    let status, noindex;
    const known = fetched.get(normalize(target));
    if (known) {
      status = 200;
      noindex = directivesFor("googlebot", known.page, known.xRobots).noindex;
    } else {
      const res = await get(target, { redirect: "manual" });
      status = res.status;
      if (status === 200 && /text\/html/i.test(res.headers["content-type"] || "")) {
        noindex = directivesFor("googlebot", parsePage(res.body), res.headers["x-robots-tag"] || "").noindex;
      }
    }
    if (status === 429) return; // rate-limited: says nothing about the target
    for (const where of sources) {
      if (status >= 300 && status < 400) {
        add("P2", "docs/13", where, `Canonical points at ${target}, which redirects. Point canonicals directly at the final URL.`, { status }, "indexability");
      } else if (status !== 200) {
        add("P2", "docs/13", where, `Canonical points at ${target}, which returns ${status || "no response"}. Google ignores a canonical whose target is not a 200.`, { status }, "indexability");
      } else if (noindex) {
        add("P2", "docs/13", where, `Canonical points at ${target}, which is \`noindex\`. That asks Google to consolidate into a page it is told not to index.`, null, "indexability");
      }
    }
  });
}

function flattenGraph(node) {
  if (Array.isArray(node)) return node.flatMap(flattenGraph);
  if (!node || typeof node !== "object") return [];
  const out = [node];
  if (Array.isArray(node["@graph"])) out.push(...node["@graph"].flatMap(flattenGraph));
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// hreflang reciprocity — a cross-page check, so it runs after the crawl
// ─────────────────────────────────────────────────────────────────────────────

function checkHreflang(results) {
  const withAlternates = results.filter((r) => r.page?.alternates?.length);
  if (!withAlternates.length) return;

  const declared = new Map();
  for (const r of withAlternates) {
    declared.set(normalize(r.url), r.page.alternates);
  }

  for (const r of withAlternates) {
    const where = new URL(r.url).pathname;
    const set = r.page.alternates;

    for (const alt of set) {
      if (!ISO_LANG.test(alt.hreflang)) {
        add("P2", "docs/02", where, `hreflang="${alt.hreflang}" is not a valid code. \`en-UK\` (should be \`en-GB\`) and underscores are the usual culprits; an invalid line is dropped.`, null, "i18n");
      }
      if (!/^https?:\/\//i.test(alt.href)) {
        add("P2", "docs/02", where, `hreflang href "${alt.href}" is not absolute.`, null, "i18n");
      }
    }

    if (!set.some((a) => normalize(a.href) === normalize(r.url))) {
      add("P2", "docs/02", where, "The hreflang set does not include this page itself. Self-reference is required.", null, "i18n");
    }
    if (!set.some((a) => a.hreflang === "x-default")) {
      add("P3", "docs/02", where, "No `x-default` in the hreflang set.", null, "i18n");
    }

    // Reciprocity can only be judged against pages we actually fetched.
    for (const alt of set) {
      const target = normalize(alt.href);
      if (!declared.has(target)) continue;
      const back = declared.get(target);
      if (!back.some((b) => normalize(b.href) === normalize(r.url))) {
        add("P1", "docs/02", where, `hreflang points to ${alt.href}, which does not point back. A one-way set is discarded in full — every language in the cluster loses the signal, not just this pair.`, { target: alt.href }, "i18n");
      }
    }
  }
}

function checkDuplicateMetadata(results) {
  const byTitle = new Map();
  const byDescription = new Map();
  for (const r of results) {
    if (!r.page) continue;
    if (r.page.title) {
      const list = byTitle.get(r.page.title) || [];
      list.push(new URL(r.url).pathname);
      byTitle.set(r.page.title, list);
    }
    if (r.page.description) {
      const list = byDescription.get(r.page.description) || [];
      list.push(new URL(r.url).pathname);
      byDescription.set(r.page.description, list);
    }
  }
  for (const [title, pages] of byTitle) {
    if (pages.length > 1) {
      add("P2", "docs/01", pages[0], `${pages.length} pages share the title "${title.slice(0, 70)}". Near-duplicate pages compete with each other and invite Google to pick its own canonical.`, { pages: pages.slice(0, 8) }, "metadata");
    }
  }
  for (const [, pages] of byDescription) {
    if (pages.length > 2) {
      add("P3", "docs/01", pages[0], `${pages.length} pages share one meta description.`, { pages: pages.slice(0, 8) }, "metadata");
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Score — docs/11 rubric, computed rather than estimated
// ─────────────────────────────────────────────────────────────────────────────

function score(results) {
  const pages = results.filter((r) => r.page);
  // GEO findings feed the GEO Score; field data depends on CrUX coverage and
  // on whether the lookup could run, so it is reported beside the score.
  const seo = findings.filter((f) => f.category !== "geo" && f.category !== "field");
  if (!pages.length) return { total: 0, pagesScored: 0, sitePenalty: 0, breakdown: [] };

  const perPage = new Map(pages.map((r) => [new URL(r.url).pathname, []]));
  for (const f of seo) {
    if (perPage.has(f.where)) perPage.get(f.where).push(f);
  }

  const weight = { P1: 12, P2: 5, P3: 1 };
  const site = seo.filter((f) => !perPage.has(f.where));
  const sitePenalty = site.reduce((sum, f) => sum + weight[f.severity], 0);

  let sum = 0;
  let capped = 0;
  for (const [, pageFindings] of perPage) {
    let value =
      100 -
      pageFindings.filter((f) => f.severity === "P2").length * 6 -
      pageFindings.filter((f) => f.severity === "P3").length * 2;
    // A P1 caps the page: a blocker means it may not be indexed at all, so
    // polish elsewhere cannot buy the points back.
    if (pageFindings.some((f) => f.severity === "P1")) {
      value = Math.min(value, 60);
      capped++;
    }
    sum += Math.max(0, value);
  }

  /* Where the points went, per docs/11 row. Page deductions are averaged over
   * the pages scored, exactly as the total is; the P1 cap is its own line
   * because it is not attributable to any one row. */
  const breakdown = Object.entries(CATEGORIES)
    .filter(([key]) => key !== "geo" && key !== "field")
    .map(([key, label]) => {
      const inCat = seo.filter((f) => f.category === key);
      const pageLoss =
        inCat
          .filter((f) => perPage.has(f.where))
          .reduce((t, f) => t + (f.severity === "P2" ? 6 : f.severity === "P3" ? 2 : 0), 0) / perPage.size;
      const siteLoss = inCat.filter((f) => !perPage.has(f.where)).reduce((t, f) => t + weight[f.severity], 0);
      return {
        category: label,
        P1: inCat.filter((f) => f.severity === "P1").length,
        P2: inCat.filter((f) => f.severity === "P2").length,
        P3: inCat.filter((f) => f.severity === "P3").length,
        pointsLost: Math.round((pageLoss + siteLoss) * 10) / 10,
      };
    });

  const total = Math.max(0, Math.round(sum / perPage.size - sitePenalty));
  return {
    total: Math.min(100, total),
    pagesScored: perPage.size,
    pagesCappedByP1: capped,
    sitePenalty,
    breakdown,
  };
}

/**
 * Internal links that end in an error or a redirect. A broken link wastes the
 * crawl and strands what it pointed to; a link to a redirect costs an extra hop
 * every time (docs/13, docs/01). Checked politely: robots.txt-disallowed and
 * state-changing-looking URLs are skipped, and the budget is capped.
 */
const RISKY_LINK = /\/(log-?out|sign-?out|logoff|delete|remove|unsubscribe|cart\/add|add-to-cart|wp-admin|wp-login)\b|[?&](action|add-to-cart|logout|delete)=/i;
async function checkInternalLinks(results) {
  if (!LINK_BUDGET) return { checked: 0 };
  // Skip only what was already fetched exactly as linked and answered 200 —
  // a trailing-slash variant or a page that answered 404 still needs checking.
  const fetchedOk = new Set(results.filter((r) => r.page).map((r) => r.url));
  // A homepage redirect to a locale or the canonical host is normal (auditPage
  // follows it), so links to `/` are not "links to a redirect".
  const root = `${ORIGIN}/`;
  const sources = new Map();
  for (const r of results) {
    if (!r.internalRaw) continue;
    const from = new URL(r.url).pathname;
    for (const link of new Set(r.internalRaw)) {
      if (fetchedOk.has(link) || link === root) continue;
      if (RISKY_LINK.test(link)) continue;
      if (robotsTxt.groups.length && !isAllowed(robotsTxt.google, pathOf(link))) continue;
      if (!sources.has(link)) sources.set(link, new Set());
      sources.get(link).add(from);
    }
  }
  // The most-linked targets first: a broken link in the navigation is broken
  // on every page.
  const targets = [...sources.keys()].sort((a, b) => sources.get(b).size - sources.get(a).size).slice(0, LINK_BUDGET);
  const checked = await pool(targets, async (link) => ({ link, res: await get(link) }));

  const broken = new Map();
  const redirected = new Map();
  for (const { link, res } of checked) {
    if (res.status === 0 || isChallenge(res)) continue;
    // 401/403 behind a link is a login wall and 429 is rate limiting; neither
    // is a broken link.
    const bucket = res.status >= 400 && ![401, 403, 429].includes(res.status) ? broken : res.status >= 300 && res.status < 400 ? redirected : null;
    if (!bucket) continue;
    for (const from of sources.get(link)) {
      if (!bucket.has(from)) bucket.set(from, []);
      bucket.get(from).push(`${new URL(link).pathname}${new URL(link).search} (${res.status})`);
    }
  }
  for (const [from, list] of broken) {
    add("P2", "docs/13", from, `Links to ${list.length} internal URL(s) that answer with an error: ${list.slice(0, 3).join(", ")}${list.length > 3 ? "…" : ""}. Fix or remove the link; a 404 behind a link wastes the crawl and the link's value.`, { links: list.slice(0, 10) }, "links");
  }
  for (const [from, list] of redirected) {
    add("P3", "docs/01", from, `Links to ${list.length} internal URL(s) that redirect: ${list.slice(0, 3).join(", ")}${list.length > 3 ? "…" : ""}. Point internal links at the final URL.`, { links: list.slice(0, 10) }, "links");
  }
  return { checked: checked.length, candidates: sources.size };
}

/**
 * Real-user Core Web Vitals (docs/05): the only measurement Google uses. CrUX
 * needs no setup through PageSpeed Insights, whose keyless quota is shared and
 * often spent; CRUX_API_KEY (free) makes it reliable. Private and local
 * origins are skipped — CrUX has no data for them, and they stay private.
 */
const CWV = [
  { key: "LCP", crux: "largest_contentful_paint", psi: "LARGEST_CONTENTFUL_PAINT_MS", good: 2500, poor: 4000, unit: "ms" },
  { key: "INP", crux: "interaction_to_next_paint", psi: "INTERACTION_TO_NEXT_PAINT", good: 200, poor: 500, unit: "ms" },
  { key: "CLS", crux: "cumulative_layout_shift", psi: "CUMULATIVE_LAYOUT_SHIFT_SCORE", good: 0.1, poor: 0.25, unit: "" },
];
async function fieldData() {
  const host = new URL(ORIGIN).hostname;
  const override = process.env.SEO_AUDIT_PSI_ENDPOINT;
  if (!override && (/^(localhost|\d+\.\d+\.\d+\.\d+|\[.*\])$/i.test(host) || /\.(local|internal|test|localhost)$/i.test(host))) {
    return { status: "skipped", note: "local or private origin" };
  }
  const key = process.env.CRUX_API_KEY || process.env.PSI_API_KEY;
  const parse = (scope, metrics, read) => {
    const out = {};
    for (const m of CWV) {
      const v = read(metrics, m);
      if (v != null && Number.isFinite(Number(v))) out[m.key] = Number(v);
    }
    return Object.keys(out).length ? { scope, ...out } : null;
  };
  try {
    if (process.env.CRUX_API_KEY && !override) {
      for (const scope of ["origin", "url"]) {
        const res = await fetch(`https://chromeuxreport.googleapis.com/v1/records:queryRecord?key=${encodeURIComponent(process.env.CRUX_API_KEY)}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(scope === "origin" ? { origin: ORIGIN, formFactor: "PHONE" } : { url: `${ORIGIN}/`, formFactor: "PHONE" }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (res.status === 404) continue;
        if (!res.ok) return { status: "unavailable", note: `CrUX API answered ${res.status}` };
        const data = await res.json();
        const r = parse(scope, data.record?.metrics || {}, (ms, m) => ms[m.crux]?.percentiles?.p75);
        if (r) return { status: "ok", source: "CrUX API (phone)", ...r };
      }
      return { status: "none", note: "not enough Chrome users for CrUX data" };
    }
    const endpoint = override || "https://www.googleapis.com/pagespeedonline/v5/runPagespeed";
    const q = new URLSearchParams({ url: `${ORIGIN}/`, strategy: "mobile", category: "performance" });
    if (key) q.set("key", key);
    const res = await fetch(`${endpoint}?${q}`, { signal: AbortSignal.timeout(Math.max(TIMEOUT_MS, 60000)) });
    if (res.status === 429) return { status: "unavailable", note: "PageSpeed Insights' shared keyless quota is spent for today — set CRUX_API_KEY (free) for reliable field data" };
    if (!res.ok) return { status: "unavailable", note: `PageSpeed Insights answered ${res.status}` };
    const data = await res.json();
    const read = (ms, m) => {
      const v = ms[m.psi]?.percentile;
      return v == null ? null : m.key === "CLS" ? v / 100 : v;
    };
    const r = parse("origin", data.originLoadingExperience?.metrics || {}, read) || parse("url", data.loadingExperience?.metrics || {}, read);
    return r ? { status: "ok", source: "CrUX via PageSpeed Insights (mobile)", ...r } : { status: "none", note: "not enough Chrome users for CrUX data" };
  } catch (error) {
    return { status: "unavailable", note: String(error.message || error).slice(0, 100) };
  }
}
function judgeFieldData(fd) {
  if (fd.status !== "ok") return;
  for (const m of CWV) {
    const v = fd[m.key];
    if (v == null) continue;
    const shown = m.unit ? `${Math.round(v)} ${m.unit}` : v.toFixed(2);
    if (v > m.poor) {
      add("P2", "docs/05", "/", `Real users' ${m.key} is poor: p75 ${shown} (${fd.scope} level, ${fd.source}); good is ≤ ${m.good}${m.unit ? ` ${m.unit}` : ""}.`, { p75: v }, "field");
    } else if (v > m.good) {
      add("P3", "docs/05", "/", `Real users' ${m.key} needs improvement: p75 ${shown} (${fd.scope} level, ${fd.source}); good is ≤ ${m.good}${m.unit ? ` ${m.unit}` : ""}.`, { p75: v }, "field");
    }
  }
}

/**
 * GEO Score, docs/11's six rows. Four are measured from what was fetched; two
 * cannot be measured by fetching a page at all and are labelled as such rather
 * than quietly awarded or quietly withheld.
 */
const ENTITY_TYPES = /^(Organization|Corporation|LocalBusiness|NewsMediaOrganization|EducationalOrganization|NGO|OnlineBusiness|OnlineStore|Person|[A-Z]\w*(Business|Store|Organization|Service))$/;

function geoScore(results, seoTotal) {
  const pages = results.filter((r) => r.page);
  if (!pages.length) return { total: 0, rows: [], capped: false };
  const home = pages.find((r) => isRoot(r.url)) || pages[0];

  const rows = [];
  rows.push({
    category: "AI crawler configuration",
    max: 20,
    points: robotsTxt.aiPolicy ? 20 : 0,
    basis: robotsTxt.aiPolicy
      ? robotsTxt.contentSignal
        ? `Content-Signal: ${robotsTxt.contentSignal}`
        : "explicit AI user-agent groups in robots.txt"
      : "no explicit AI-crawler position in robots.txt",
  });

  const judged = pages.filter((r) => r.page.subjectRendered !== null);
  const rendered = judged.filter((r) => r.page.subjectRendered);
  const renderShare = judged.length ? rendered.length / judged.length : 1;
  rows.push({
    category: "Extractable rendering",
    max: 20,
    points: Math.round(20 * renderShare),
    basis: `${rendered.length}/${judged.length} pages carry their own subject in the raw HTML`,
  });

  const structured = pages.filter((r) => r.page.subheadings >= 2 && r.page.lists >= 1);
  rows.push({
    category: "Extractable content structure",
    max: 15,
    points: Math.round((15 * structured.length) / pages.length),
    basis: `${structured.length}/${pages.length} pages have ≥2 h2/h3 and a list or table (heuristic — whether sections lead with a direct answer needs a reader)`,
    heuristic: true,
  });

  const homeNodes = home.nodes || [];
  const entity = homeNodes.find((n) => [].concat(n["@type"] || []).some((t) => ENTITY_TYPES.test(String(t))));
  const sameAs = entity ? [].concat(entity.sameAs || []).filter(Boolean) : [];
  const website = homeNodes.some((n) => [].concat(n["@type"] || []).includes("WebSite"));
  let entityPoints = 0;
  if (entity) entityPoints += 8;
  if (sameAs.length) entityPoints += 8;
  if (website) entityPoints += 4;
  rows.push({
    category: "Entity authority",
    max: 20,
    points: entityPoints,
    basis: `homepage: ${entity ? `${[].concat(entity["@type"]).join("/")} entity` : "no Organization/Person entity"}, ${sameAs.length} sameAs link(s), ${website ? "WebSite node" : "no WebSite node"} — About page and author bylines still need a human check`,
  });
  if (!entity || !sameAs.length) {
    add("P3", "docs/10", "/", entity
      ? "The homepage's entity has no `sameAs`. Links to the profiles you control (Wikidata, LinkedIn, GitHub, socials) are the highest-leverage entity signal for AI answer engines."
      : "The homepage declares no `Organization` or `Person` entity in JSON-LD. Answer engines resolve *who* is speaking from it, and `sameAs` on it is the highest-leverage GEO addition.", null, "geo");
  }

  rows.push({
    category: "Classic-SEO prerequisite",
    max: 15,
    points: Math.round(seoTotal * 0.15),
    basis: `round(SEO Score ${seoTotal} × 0.15)`,
  });
  rows.push({
    category: "No wasted/counterproductive GEO effort",
    max: 10,
    points: 10,
    basis: "not measurable by fetching pages — awarded provisionally; verify no unsourced 'AI SEO' tactics were shipped",
    heuristic: true,
  });

  let total = rows.reduce((t, r) => t + r.points, 0);
  // docs/11: a GEO blocker caps the score at 60 — no deliberate AI-crawler
  // decision, or a homepage whose subject is not in its server-rendered HTML.
  const capped = !robotsTxt.aiPolicy || home.page.subjectRendered === false;
  if (capped) total = Math.min(total, 60);
  return { total, rows, capped };
}

// ─────────────────────────────────────────────────────────────────────────────
// Report
// ─────────────────────────────────────────────────────────────────────────────

const KIND_LABEL = {
  search: "Search engine",
  "ai-search": "AI search / answers",
  "ai-user": "AI, user-triggered",
  "ai-training": "AI training",
};

function markdown(report) {
  const bySeverity = (s) => report.findings.filter((f) => f.severity === s);
  const section = (s, title) => {
    const list = bySeverity(s);
    if (!list.length) return `### ${title}\n\nNone.\n`;
    const grouped = new Map();
    for (const f of list) {
      const key = f.message.replace(/\d+/g, "#");
      const entry = grouped.get(key) || { ...f, where: [] };
      entry.where.push(f.where);
      grouped.set(key, entry);
    }
    return (
      `### ${title} (${list.length})\n\n` +
      [...grouped.values()]
        .map(
          (f) =>
            `- **${f.message}**\n  - \`${f.where.slice(0, 6).join("`, `")}\`${f.where.length > 6 ? ` _+${f.where.length - 6} more_` : ""}\n  - Rule: \`${f.doc}\` · ${CATEGORIES[f.category]}`,
        )
        .join("\n") +
      "\n"
    );
  };

  // docs/11: a score built on a sample is provisional, and says so.
  const coverage =
    report.sitemapUrlCount > report.sitemapUrlsVisited
      ? `provisional — ${report.sitemapUrlsVisited}/${report.sitemapUrlCount} sitemap URLs sampled`
      : `${report.pagesFetched} pages fetched, full sitemap coverage`;

  const matrix = report.crawlers.length
    ? `| Crawler | Kind | Used by | robots.txt (homepage) | Rule group | Live UA probe |
|---|---|---|---|---|---|
${report.crawlers
  .map(
    (c) =>
      `| ${c.name} | ${KIND_LABEL[c.kind]} | ${c.engine} | ${c.allowedRoot ? "✅ allowed" : "⛔ blocked"} | \`${c.via ?? "(none — allowed)"}\`${c.crawlDelay ? ` · Crawl-delay ${c.crawlDelay}` : ""} | ${c.live ?? "—"} |`,
  )
  .join("\n")}

${report.liveProbe ? `The live probe requested the homepage with each crawler's user agent from this machine (a browser got ${report.liveProbe.browserStatus}${report.liveProbe.browserChallenged ? ", a challenge — so the probe is inconclusive" : ""}). It shows what the server does with the user agent; it cannot show what the real crawler, coming from its own verified IPs, receives.` : "The live user-agent probe was skipped."}

Allowing or blocking an AI crawler is a policy decision (\`docs/10\`), not a defect. Blocking a search engine is a defect unless someone decided it.${report.contentSignal ? `\n\n\`Content-Signal: ${report.contentSignal}\`` : ""}`
    : (report.robotsUnreachable
        ? `robots.txt ${report.robotsStatus ? `answered ${report.robotsStatus}` : "did not answer"}, so no crawler access can be resolved: Google stops crawling a site in that state (see the P1 finding).`
        : `robots.txt answered ${report.robotsStatus} and carries no rules, so every crawler is treated as allowed.`) +
      (report.liveProbe?.results && Object.keys(report.liveProbe.results).length
        ? `\n\nLive UA probe (the homepage, requested with each crawler's user agent; a browser got ${report.liveProbe.browserStatus}): ${Object.entries(report.liveProbe.results).map(([name, v]) => `${name} ${v}`).join(" · ")}.`
        : "");

  return `# SEO audit — ${report.origin}

_Generated ${report.generatedAt} · ${coverage} · seo-audit ${report.tool}${report.tlsVerified ? "" : " · **TLS certificates were not verified**"}_${report.ownUserAgentRefused === 429 ? `

> **The server kept answering this tool 429 Too Many Requests, even after it backed off**, so the pages it limited were not audited and the scores below are not meaningful. Re-run with \`--concurrency 1 --delay 2000\` or a longer delay.` : report.ownUserAgentRefused ? `

> **The server refused this tool's user agent (${report.ownUserAgentRefused})**, so the pages it refused were not audited and the scores below are not meaningful. If this is your site, allow the tool in the WAF for the audit, or re-run with \`--user-agent\` set to an identity your own rules accept.` : ""}

## SEO Score: ${report.score.total}/100 (${coverage})

${report.score.pagesScored} pages scored · ${report.score.pagesCappedByP1} capped at 60 by a P1 · site-level penalty ${report.score.sitePenalty}.

| Severity | Count | Meaning |
|---|---:|---|
| P1 | ${bySeverity("P1").length} | Crawl or index blocker — the page may not be indexed at all |
| P2 | ${bySeverity("P2").length} | Indexed but misrepresented |
| P3 | ${bySeverity("P3").length} | Hygiene |

### Where the points went (\`docs/11\` rows)

| Category | P1 | P2 | P3 | ≈ points lost |
|---|---:|---:|---:|---:|
${report.score.breakdown.map((b) => `| ${b.category} | ${b.P1} | ${b.P2} | ${b.P3} | ${b.pointsLost} |`).join("\n")}

Core Web Vitals are not in this number: they come from CrUX field data, not from fetching a page (\`docs/05\`).

### Real-user Core Web Vitals (CrUX, p75)

${report.fieldData.status === "ok" ? `| Metric | p75 | Good ≤ |
|---|---:|---:|
${CWV.filter((m) => report.fieldData[m.key] != null).map((m) => `| ${m.key} | ${m.unit ? `${Math.round(report.fieldData[m.key])} ${m.unit}` : report.fieldData[m.key].toFixed(2)} | ${m.good}${m.unit ? ` ${m.unit}` : ""} |`).join("\n")}

${report.fieldData.scope === "origin" ? "Whole-origin" : "Homepage"} data from ${report.fieldData.source}. Poor values are P2 findings, needs-improvement P3.` : `Not available: ${report.fieldData.note}.`}

Server response (time to headers, median over the pages fetched): ${report.medianResponseMs != null ? `${report.medianResponseMs} ms` : "n/a"} — context for crawl capacity (\`docs/12\`), not a score. Internal link targets checked: ${report.linksChecked}.${report.rateLimit.responses429 ? `

**Rate limiting:** the server answered this tool 429 Too Many Requests ${report.rateLimit.responses429} time(s). The tool waited (honouring \`Retry-After\`), retried, and widened the gap between requests to ${report.rateLimit.delayMs.final} ms; ${report.rateLimit.recoveredByRetry} request(s) then succeeded${report.rateLimit.stillLimited ? `, ${report.rateLimit.stillLimited} stayed limited` : ""}.${report.rateLimit.robotsTxtLimited ? " robots.txt was among them: a 429 on robots.txt stops Googlebot crawling the whole site while it lasts (`docs/12`), so make sure verified crawlers are never rate-limited there." : ""}` : ""}

## GEO Score: ${report.geo.total}/100 (provisional — automated)${report.geo.capped ? " · capped at 60 by a GEO blocker" : ""}

| Category | Points | / Max | Basis |
|---|---:|---:|---|
${report.geo.rows.map((r) => `| ${r.category}${r.heuristic ? " _(heuristic)_" : ""} | ${r.points} | ${r.max} | ${r.basis} |`).join("\n")}

Caveat: these are technical SEO/GEO readiness scores, not a ranking or traffic guarantee. Off-page factors — backlinks, content quality, competition — are out of scope and are not measured here.

## Crawler access (robots.txt, resolved per RFC 9309)

${matrix}

## Findings

${section("P1", "P1 — blockers")}
${section("P2", "P2 — misrepresentation")}
${section("P3", "P3 — hygiene")}

## Pages fetched

${report.pages.map((p) => `- \`${p.path}\` — ${p.status}${p.challenged ? " (bot challenge — not audited)" : ""}${p.title ? ` — ${p.title.slice(0, 70)}` : ""}`).join("\n")}
`;
}

// ─────────────────────────────────────────────────────────────────────────────
// Run
// ─────────────────────────────────────────────────────────────────────────────

const started = Date.now();
log(`seo-audit ${VERSION} → ${ORIGIN}`);

// A server that refuses this tool's user agent has made a decision about
// unknown bots. The tool respects it rather than disguising itself: it says so,
// and the site's owner can allow the tool or pass --user-agent deliberately.
let ownUaRefused = null;
{
  const own = await get(`${ORIGIN}/`, { redirect: "follow" });
  if ([401, 403, 429].includes(own.status) || isChallenge(own) || dropped(own)) {
    ownUaRefused = own.status || "a dropped connection";
    log(own.status === 429
      ? `  the server still answers 429 after backing off — try --concurrency 1 --delay 2000`
      : `  the server refused this tool's user agent (${own.status}) — pages it refuses are not audited`);
  }
}

const robotsTxt = await checkRobots();
// Field data is the slowest call (PageSpeed Insights runs Lighthouse); start it
// now and collect it at the end.
const fieldPromise = FIELD_DATA_ON ? fieldData() : Promise.resolve({ status: "skipped", note: "--no-field-data" });
await checkHostConsolidation();
const liveBots = LIVE_BOTS_ON ? await checkLiveCrawlers(`${ORIGIN}/`) : null;

const sitemapUrls = (
  await collectSitemapUrls(robotsTxt.sitemaps.length ? robotsTxt.sitemaps : [`${ORIGIN}/sitemap.xml`])
).filter((u) => {
  try {
    return new URL(u).origin === ORIGIN;
  } catch {
    return false;
  }
});
const fromSitemap = new Set(sitemapUrls.map(normalize));
log(`  sitemap: ${sitemapUrls.length} URLs`);
if (!sitemapUrls.length) {
  add("P2", "docs/06", "/sitemap.xml", "No sitemap URLs found (none advertised in robots.txt, and /sitemap.xml is missing or empty). Only the homepage was audited.", null);
}

// Sample across the sitemap rather than taking the head of it — the first N
// entries of a catalogue are all one template and would hide every other.
const sampled = [];
if (sitemapUrls.length) {
  const step = Math.max(1, Math.floor(sitemapUrls.length / MAX_PAGES));
  for (let i = 0; i < sitemapUrls.length && sampled.length < MAX_PAGES; i += step) {
    sampled.push(sitemapUrls[i]);
  }
}
// Dedupe on the normalised form: a sitemap that lists the origin without its
// trailing slash would otherwise be fetched twice and then reported as two
// pages sharing a title.
const seeds = [];
const seenSeeds = new Set();
for (const candidate of [`${ORIGIN}/`, ...sampled]) {
  const key = normalize(candidate);
  if (seenSeeds.has(key)) continue;
  seenSeeds.add(key);
  seeds.push(candidate);
  if (seeds.length >= MAX_PAGES) break;
}

log(`  auditing ${seeds.length} pages…`);
const results = await pool(seeds, auditPage);

checkHreflang(results);
checkDuplicateMetadata(results);
await checkCanonicalTargets(results);
const linkCheck = await checkInternalLinks(results);
const field = await fieldPromise;
judgeFieldData(field);
const responseTimes = results.map((r) => r.headersMs).filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
const medianResponseMs = responseTimes.length ? responseTimes[Math.floor(responseTimes.length / 2)] : null;

if (challenged.length) {
  add(
    "P2",
    "docs/12",
    "(bot protection)",
    `${challenged.length} of ${results.length} URLs answered this tool with a bot-protection challenge instead of the page, so they were not audited or scored. That is expected from a datacenter IP; what matters is that real Googlebot and Bingbot get through — check Search Console Crawl stats for a 403/503 spike and URL Inspection on one of these URLs, and allow verified bots in the WAF. A challenge served to a verified search crawler is a P1.`,
    { examples: challenged.slice(0, 5) },
  );
}

if (rateLimitedPages.length) {
  add(
    "P2",
    "docs/12",
    "(rate limiting)",
    `${rateLimitedPages.length} of ${results.length} URLs still answered this tool 429 Too Many Requests after it backed off (gap between requests raised to ${rateLimit.maxDelayMs} ms), so they were not audited or scored. Re-run with \`--concurrency 1 --delay ${Math.max(2000, rateLimit.maxDelayMs)}\` for a complete audit. For search: a 429 makes Googlebot's capacity limit fall, and URLs that answer 429 for more than 1–2 days may be dropped from the index — check Crawl stats for 429s, and exempt verified crawlers from per-IP rate limits.`,
    { examples: rateLimitedPages.slice(0, 5), retriesStopped: rateLimit.retriesStopped },
  );
}

// Probe 404 handling on the distinct path prefixes we saw, since a soft 404 is
// per-template rather than site-wide.
const prefixes = [
  ...new Set(
    results
      .filter((r) => r.page)
      .map((r) => new URL(r.url).pathname.split("/").filter(Boolean)[0])
      .filter((segment) => segment && !segment.includes("."))
      .map((segment) => `/${segment}`),
  ),
].slice(0, 6);
await checkNotFound([...new Set(["/", ...EXTRA_404.map((p) => (p.startsWith("/") ? p : `/${p}`)), ...prefixes])]);

const seoScore = score(results);
const geo = geoScore(results, seoScore.total);

const report = {
  tool: VERSION,
  origin: ORIGIN,
  generatedAt: new Date().toISOString(),
  durationMs: Date.now() - started,
  tlsVerified: TLS_VERIFIED,
  userAgent: UA,
  ownUserAgentRefused: ownUaRefused,
  robotsUnreachable: Boolean(robotsTxt.unreachable),
  robotsStatus: robotsTxt.status ?? 200,
  rateLimit: { responses429: rateLimit.hits, recoveredByRetry: rateLimit.recovered, stillLimited: rateLimit.gaveUp.length, robotsTxtLimited: rateLimit.robots, delayMs: { requested: DELAY_MS, final: gate.delay } },
  pagesFetched: results.filter((r) => r.page).length,
  sitemapUrlCount: sitemapUrls.length,
  sitemapUrlsVisited: seeds.filter((u) => fromSitemap.has(normalize(u))).length,
  score: seoScore,
  geo,
  contentSignal: robotsTxt.contentSignal,
  crawlers: robotsTxt.matrix.map(({ resolved, tokens, fallbacks, ...c }) => ({ ...c, live: liveBots?.live[c.name] ?? null })),
  liveProbe: liveBots ? { browserStatus: liveBots.baseStatus, browserChallenged: liveBots.baseChallenged, results: liveBots.live } : null,
  linksChecked: linkCheck.checked,
  medianResponseMs,
  fieldData: field,
  findings: findings.sort((a, b) => a.severity.localeCompare(b.severity)),
  pages: results.map((r) => ({
    path: new URL(r.url).pathname,
    status: r.status,
    challenged: Boolean(r.challenged),
    title: r.page?.title ?? null,
    canonical: r.page?.canonical ?? null,
    words: r.page?.wordCount ?? 0,
  })),
};

if (JSON_OUT) writeFileSync(JSON_OUT, JSON.stringify(report, null, 2));
if (MD_OUT) writeFileSync(MD_OUT, markdown(report));

const p1 = findings.filter((f) => f.severity === "P1").length;
const p2 = findings.filter((f) => f.severity === "P2").length;
const p3 = findings.filter((f) => f.severity === "P3").length;

console.log(
  `\n${ORIGIN} — SEO Score ${report.score.total}/100 · GEO Score ${geo.total}/100  ·  P1 ${p1}  P2 ${p2}  P3 ${p3}  ·  ${report.pagesFetched} pages, ${sitemapUrls.length} sitemap URLs, ${Math.round(report.durationMs / 1000)}s`,
);
if (!JSON_OUT && !MD_OUT && !QUIET) {
  console.log("\n" + markdown(report));
}

const failing = FAIL_ON === "NEVER" ? 0 : FAIL_ON === "P2" ? p1 + p2 : p1;
process.exit(failing > 0 ? 1 : 0);
