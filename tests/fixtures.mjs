/**
 * Two tiny sites served from memory: one that does everything right, one that
 * carries every defect the audit tools claim to catch. The tests assert both
 * directions — the broken site is caught, and the healthy one is left alone.
 * A checker that cries wolf on a clean site is as broken as one that misses.
 */
import http from "node:http";
import https from "node:https";
import { gzipSync } from "node:zlib";

const page = ({ title, h1, canonical, lang = "en", head = "", body = "", jsonLd }) => `<!doctype html>
<html lang="${lang}"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<meta name="description" content="${title} — a description long enough to be a real summary of the page.">
<meta property="og:title" content="${title}"><meta property="og:image" content="/og.png">
${canonical ? `<link rel="canonical" href="${canonical}">` : ""}
${head}
${jsonLd ? `<script type="application/ld+json">${JSON.stringify(jsonLd)}</script>` : ""}
</head><body><main><h1>${h1}</h1>${body}</main></body></html>`;

const prose = "<p>" + "Real server-rendered words about this subject. ".repeat(30) + "</p>";
const structure = "<h2>What it is</h2><ul><li>One</li><li>Two</li></ul><h2>How it works</h2><table><tr><td>x</td></tr></table>";

export function healthySite(origin) {
  const org = {
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "Organization", name: "Healthy", url: origin, sameAs: ["https://github.com/example"] },
      { "@type": "WebSite", name: "Healthy", url: origin },
      { "@type": "BreadcrumbList", itemListElement: [{ "@type": "ListItem", position: 1, name: "Home", item: origin }] },
    ],
  };
  const alt = (path) =>
    `<link rel="alternate" hreflang="en" href="${origin}/en${path}"><link rel="alternate" hreflang="tr" href="${origin}/tr${path}"><link rel="alternate" hreflang="x-default" href="${origin}/en${path}">`;
  const nav = `<nav><a href="/">Home</a> <a href="/en/guide">Guide</a> <a href="/tr/guide">Rehber</a></nav>`;
  const routes = {
    "/robots.txt": [200, "text/plain", `User-agent: *\nDisallow: /admin/\n\nUser-agent: GPTBot\nDisallow: /\n\nUser-agent: OAI-SearchBot\nAllow: /\n\nSitemap: ${origin}/sitemap.xml.gz\n`],
    "/sitemap.xml.gz": [200, "application/gzip", gzipSync(`<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${["/", "/en/guide", "/tr/guide"].map((p, i) => `<url><loc>${origin}${p}</loc><lastmod>2026-0${i + 1}-15</lastmod></url>`).join("")}</urlset>`)],
    "/": [200, "text/html", page({ title: "Healthy — home", h1: "Healthy home page", canonical: `${origin}/`, jsonLd: org, body: nav + structure + prose + '<img src="/hero.png" alt="Hero" width="800" height="400">' })],
    "/en/guide": [200, "text/html", page({ title: "The guide", h1: "The complete guide", canonical: `${origin}/en/guide`, head: alt("/guide"), jsonLd: { "@context": "https://schema.org", "@type": "Article", headline: "The guide" }, body: nav + structure + prose })],
    "/tr/guide": [200, "text/html", page({ title: "Rehber", h1: "Eksiksiz rehber", lang: "tr", canonical: `${origin}/tr/guide`, head: alt("/guide"), jsonLd: { "@context": "https://schema.org", "@type": "Article", headline: "Rehber" }, body: nav + structure + prose })],
  };
  return { routes, headers: {} };
}

export function brokenSite(origin) {
  const nav = `<a href="/">Home</a>`;
  const routes = {
    "/robots.txt": [200, "text/plain", `User-agent: *\nDisallow: /private\nDisallow: /_assets/\n\nUser-agent: bingbot\nDisallow: /\n\nSitemap: ${origin}/sitemap.xml\n`],
    "/sitemap.xml": [200, "application/xml", `<urlset>${["/", "/a", "/private/x", "/old", "/en/one", "/fr/one", "/product"].map((p) => `<url><loc>${origin}${p}</loc><lastmod>2026-10-01</lastmod></url>`).join("")}</urlset>`],
    // Canonical points at a noindex page; a render-critical script is disallowed.
    "/": [200, "text/html", page({ title: "Broken", h1: "Broken home here", canonical: `${origin}/a`, head: `<script src="/_assets/app.js"></script>`, body: nav + '<img data-src="/lazy.png" alt="x">' })],
    // noindex arrives as a header, not a meta tag.
    "/a": [200, "text/html", page({ title: "Page A", h1: "Page A subject", canonical: `${origin}/a`, body: nav + prose })],
    "/private/x": [200, "text/html", page({ title: "Private", h1: "Private thing here", canonical: `${origin}/private/x`, body: nav })],
    // One-way hreflang: /en/one lists /fr/one, /fr/one does not list it back.
    "/en/one": [200, "text/html", page({ title: "One EN", h1: "One in English", canonical: `${origin}/en/one`, head: `<link rel="alternate" hreflang="en" href="${origin}/en/one"><link rel="alternate" hreflang="fr" href="${origin}/fr/one">`, body: nav + prose })],
    "/fr/one": [200, "text/html", page({ title: "One FR", h1: "Un en français", lang: "fr", canonical: `${origin}/fr/one`, head: `<link rel="alternate" hreflang="fr" href="${origin}/fr/one">`, body: nav + prose })],
    // Product with a rating that has nothing behind it.
    "/product": [200, "text/html", page({ title: "Product", h1: "Product name here", canonical: `${origin}/product`, jsonLd: { "@context": "https://schema.org", "@type": "Product", name: "P", aggregateRating: { "@type": "AggregateRating", ratingValue: 5 } }, body: nav + prose })],
  };
  return { routes, headers: { "/a": { "x-robots-tag": "noindex" } }, redirects: { "/old": "/a" }, softPrefixes: ["/a/"] };
}

/** Homepage noindex written content-first — the order the old smoke regex missed. */
export function noindexSite(origin) {
  return {
    routes: {
      "/robots.txt": [200, "text/plain", `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n`],
      "/sitemap.xml": [200, "application/xml", `<urlset><url><loc>${origin}/</loc></url></urlset>`],
      "/": [200, "text/html", page({ title: "Staging", h1: "Staging leak here", canonical: `${origin}/`, head: `<meta content='noindex, nofollow' name='robots'>`, jsonLd: { "@type": "WebPage" } })],
    },
    headers: {},
  };
}

/** A one-page site whose robots.txt is whatever the test needs — a status
 *  code, a Crawl-delay in the default group, an AIPREF training group. */
export function robotsSite(status, body = "") {
  return (origin) => ({
    routes: {
      "/robots.txt": [status, "text/plain", body],
      "/sitemap.xml": [200, "application/xml", `<urlset><url><loc>${origin}/</loc></url></urlset>`],
      "/": [200, "text/html", page({ title: "Robots fixture", h1: "Robots fixture", canonical: `${origin}/`, body: prose, jsonLd: { "@type": "WebPage" } })],
    },
    headers: {},
  });
}

/** Sitemaps Google cannot read as written: an index nested inside an index,
 *  an HTML page of links offered as a sitemap, curly quotes in the XML, and
 *  `lastmod` times with no zone offset. */
export function sitemapSite(origin) {
  const home = page({ title: "Sitemap fixture", h1: "Sitemap fixture", canonical: `${origin}/`, body: prose, jsonLd: { "@type": "WebPage" } });
  return {
    routes: {
      "/robots.txt": [200, "text/plain", `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap_index.xml\nSitemap: ${origin}/sitemap.html\nSitemap: ${origin}/quoted.xml\n`],
      "/sitemap_index.xml": [200, "application/xml", `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>${origin}/nested_index.xml</loc></sitemap></sitemapindex>`],
      "/nested_index.xml": [200, "application/xml", `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>${origin}/pages.xml</loc></sitemap></sitemapindex>`],
      "/pages.xml": [200, "application/xml", `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${origin}/</loc><lastmod>2026-11-30T09:15:00</lastmod></url></urlset>`],
      "/sitemap.html": [200, "text/html", `<!doctype html><html><body><a href="/">Home</a></body></html>`],
      "/quoted.xml": [200, "application/xml", `<urlset xmlns=\u201Chttp://www.sitemaps.org/schemas/sitemap/0.9\u201D><url><loc>${origin}/</loc><lastmod>2026-11-30T09:15:00+00:00</lastmod></url></urlset>`],
      "/": [200, "text/html", home],
    },
    headers: {},
  };
}

/** Bing's AI preferences: a page-level grounding opt-out in the bingbot meta,
 *  and an unscoped `ai-training:disallow` in the header that must not be read
 *  as a crawler name (which would hide the `noindex` after it). */
export function bingAiSite(origin) {
  return {
    routes: {
      "/robots.txt": [200, "text/plain", `User-agent: *\nAllow: /\n\nUser-agent: __usage_ai-training\nDisallow: /\n\nSitemap: ${origin}/sitemap.xml\n`],
      "/sitemap.xml": [200, "application/xml", `<urlset><url><loc>${origin}/</loc></url><url><loc>${origin}/hidden</loc></url><url><loc>${origin}/legacy</loc></url></urlset>`],
      "/": [200, "text/html", page({ title: "Bing AI fixture", h1: "Bing AI fixture", canonical: `${origin}/`, head: `<meta name="bingbot" content="ai-grounding:disallow">`, body: prose, jsonLd: { "@type": "WebPage" } })],
      "/hidden": [200, "text/html", page({ title: "Hidden page", h1: "Hidden page here", canonical: `${origin}/hidden`, body: prose })],
      "/legacy": [200, "text/html", page({ title: "Legacy page", h1: "Legacy page here", canonical: `${origin}/legacy`, head: `<meta name="bingbot" content="noarchive">`, body: prose })],
    },
    headers: { "/hidden": { "x-robots-tag": "ai-training:disallow, noindex" } },
  };
}

/** A site whose server decides by user agent, links to pages that are gone or
 *  moved, writes robots.txt lines nobody obeys, and has poor real-user CWV
 *  (served from /psi, standing in for PageSpeed Insights). */
export function edgeSite(origin) {
  const ua = (req) => req.headers["user-agent"] || "";
  const home = (extraHead = "", body = prose + prose + structure) =>
    page({ title: "Edge fixture", h1: "Edge fixture home", canonical: `${origin}/`, head: extraHead, body: `<nav><a href="/page">Page</a></nav>${body}`, jsonLd: { "@type": "WebPage" } });
  return {
    routes: {
      "/robots.txt": [200, "text/plain", `Disallow: /early\nUser-agent: *\nAllow: /\nNoindex: /private\nDissallow: /tmp\n\nUser-agent: GPTBot\nAllow: /\n\nSitemap: ${origin}/sitemap.xml\n`],
      "/sitemap.xml": [200, "application/xml", `<urlset><url><loc>${origin}/</loc></url><url><loc>${origin}/page</loc></url><url><loc>${origin}/page</loc></url></urlset>`],
      "/": [200, "text/html", home()],
      "/page": [200, "text/html", page({ title: "A page", h1: "A page here", canonical: `${origin}/`, body: `<a href="/">Home</a> <a href="/missing">Missing</a> <a href="/moved">Moved</a> <a onclick="go()">Go</a> <a href="/">Read more</a>` + prose })],
      "/psi": [200, "application/json", JSON.stringify({ originLoadingExperience: { metrics: { LARGEST_CONTENTFUL_PAINT_MS: { percentile: 5200 }, INTERACTION_TO_NEXT_PAINT: { percentile: 350 }, CUMULATIVE_LAYOUT_SHIFT_SCORE: { percentile: 5 } } } })],
    },
    headers: {},
    redirects: { "/moved": "/page" },
    hook(req, path) {
      if (path !== "/") return null;
      if (/GPTBot/.test(ua(req))) return [403, "text/html", "Forbidden"];
      if (/ClaudeBot/.test(ua(req))) return "drop";
      if (/PerplexityBot/.test(ua(req))) return [402, "text/plain", "Payment required"];
      if (/Googlebot/.test(ua(req))) return [200, "text/html", home(`<meta name="robots" content="noindex">`)];
      if (/bingbot/.test(ua(req))) return [200, "text/html", home("", "<p>Short.</p>")];
      return null;
    },
  };
}

/** The healthy site behind a WAF that refuses unknown bots, this tool included. */
export function wafSite(origin) {
  const site = healthySite(origin);
  site.hook = (req) => (/seo-audit|bot\b|Bot\//i.test(req.headers["user-agent"] || "") ? [403, "text/html", "<title>Access denied</title>"] : null);
  return site;
}

/** Edge cases a review found: no robots.txt at all while the edge blocks an AI
 *  bot, a homepage that redirects to a locale, and a canonical that is not a URL. */
export function quirkSite(origin) {
  return {
    routes: {
      "/sitemap.xml": [200, "application/xml", `<urlset><url><loc>${origin}/en/</loc></url><url><loc>${origin}/en/page</loc></url></urlset>`],
      "/en/": [200, "text/html", page({ title: "Home EN", h1: "Home in English", canonical: `${origin}/en/`, body: `<a href="/">Logo</a> <a href="/en/page">Page</a>` + prose })],
      "/en/page": [200, "text/html", page({ title: "Page EN", h1: "A page in English", canonical: "https://", body: `<a href="/">Logo</a>` + prose })],
    },
    headers: {},
    redirects: { "/": "/en/" },
    hook: (req, path) => (path === "/en/" && /GPTBot/.test(req.headers["user-agent"] || "") ? [403, "text/html", "Forbidden"] : null),
  };
}

/** A homepage that is simply broken, and a robots.txt that is an HTML page. */
export function brokenServerSite() {
  return {
    routes: {
      "/robots.txt": [200, "text/html", "<!doctype html><html><head><title>App</title></head><body><div id=app></div></body></html>"],
      "/": [500, "text/html", "<html><body>Internal error</body></html>"],
    },
    headers: {},
  };
}

/** An HTTPS page that loads a script and an image over http://. */
export function mixedSite(origin) {
  return {
    routes: {
      "/robots.txt": [200, "text/plain", `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n`],
      "/sitemap.xml": [200, "application/xml", `<urlset><url><loc>${origin}/</loc></url></urlset>`],
      "/": [200, "text/html", page({ title: "Mixed", h1: "Mixed content", canonical: `${origin}/`, head: `<script src="http://cdn.example.com/app.js"></script><link rel="stylesheet" href="http://cdn.example.com/a.css"><link rel="alternate" hreflang="en" href="http://example.com/">`, body: prose + `<img src="http://cdn.example.com/a.png" alt="a" width="1" height="1">`, jsonLd: { "@type": "WebPage" } })],
    },
    headers: {},
  };
}

/** Markup a careless reader gets wrong: end tags with whitespace or attributes
 *  before their `>`, comments, a character reference escaped twice, custom
 *  elements whose names start like `title` or `script`, and a script left open. */
export function markupSite(origin) {
  const hidden =
    `<script>var hidden = "alpha beta gamma";</script >` +
    `<style>.x { content: "delta" }</style\n>` +
    `<SCRIPT type="module">eta theta</SCRIPT data-x="1">` +
    // `</script-x>` is not an end tag, so it does not close the script.
    `<script>var s = "</script-x>"; iota kappa</script>`;
  // Custom elements are text like any other, and `<!-->` is an empty comment.
  const visible = `<p>one</p><title-bar>two</title-bar><script-x>three</script-x><!-->four<!-- epsilon > zeta -->`;
  // Left open, a script runs to the end of the document.
  const unclosed = `<script>lambda mu`;
  return {
    routes: {
      "/robots.txt": [200, "text/plain", `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n`],
      "/sitemap.xml": [200, "application/xml", `<urlset><url><loc>${origin}/</loc></url><url><loc>${origin}/shell</loc></url><url><loc>${origin}/streamed</loc></url></urlset>`],
      // Five visible words; everything else is script, style or comment.
      "/": [200, "text/html", page({ title: "Fish &amp;lt;3 Chips &#8211; Five<!-- --> items", h1: "Visible", canonical: `${origin}/`, head: `<script type="application/ld+json">{"@context":"https://schema.org","@type":"WebSite","name":"Fish"}</script >`, body: hidden + visible + unclosed })],
      // A client-rendered shell: its subject is only ever named inside a script.
      "/shell": [200, "text/html", page({ title: "Shell subject here", h1: "", canonical: `${origin}/shell`, body: `<div id="app"></div><script>render("Shell subject here")</script >` })],
      // Streamed metadata: the real <title> arrives after a <title-bar> element.
      "/streamed": [200, "text/html", `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="canonical" href="${origin}/streamed"></head><body><title-bar>Site menu</title-bar><main><h1>Streamed page</h1><p>Words about the streamed page.</p></main><title>Streamed page title</title></body></html>`],
    },
    headers: {},
  };
}

/** Serves a fixture over HTTP, or over HTTPS when given `{ key, cert }`. */
export function serve(build, tls) {
  return new Promise((resolve) => {
    const handler = (req, res) => {
      const path = req.url.split("?")[0];
      const site = server.site;
      // A fixture can answer by user agent, the way an edge rule or a server
      // that sniffs crawlers does. "drop" closes the connection unanswered.
      const hooked = site.hook?.(req, path);
      if (hooked === "drop") return req.socket.destroy();
      if (hooked) {
        const [status, type, body, headers = {}] = hooked;
        res.writeHead(status, { "content-type": type, ...headers });
        return res.end(body);
      }
      if (site.redirects?.[path]) {
        res.writeHead(301, { location: site.redirects[path] });
        return res.end();
      }
      const route = site.routes[path];
      if (!route) {
        const soft = (site.softPrefixes || []).some((p) => path.startsWith(p));
        res.writeHead(soft ? 200 : 404, { "content-type": "text/html" });
        return res.end("<html><head><title>Not found</title></head><body>Not found</body></html>");
      }
      const [status, type, body] = route;
      res.writeHead(status, { "content-type": type, ...(site.headers[path] || {}) });
      res.end(body);
    };
    const server = tls ? https.createServer(tls, handler) : http.createServer(handler);
    server.listen(0, "127.0.0.1", () => {
      const origin = `${tls ? "https" : "http"}://127.0.0.1:${server.address().port}`;
      server.site = build(origin);
      resolve({ origin, close: () => new Promise((r) => server.close(r)) });
    });
  });
}
