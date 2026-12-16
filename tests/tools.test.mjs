import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { bingAiSite, brokenServerSite, brokenSite, edgeSite, quirkSite, wafSite, healthySite, markupSite, mixedSite, noindexSite, robotsSite, serve, sitemapSite } from "./fixtures.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const run = (cmd, args, env = {}) =>
  new Promise((resolve) => {
    execFile(cmd, args, { cwd: root, env: { ...process.env, ...env } }, (error, stdout, stderr) =>
      resolve({ code: error ? error.code ?? 1 : 0, stdout, stderr }),
    );
  });

async function audit(build, extra = [], { tls, env } = {}) {
  const site = await serve(build, tls);
  const dir = mkdtempSync(join(tmpdir(), "seo-audit-"));
  const out = join(dir, "report.json");
  const md = join(dir, "report.md");
  try {
    // 429 backoff waits are scaled down (1000 ms → 5 ms per unit) so the suite stays fast.
    const vars = { SEO_AUDIT_BACKOFF_MS: "5", ...(typeof env === "function" ? env(site.origin) : env) };
    const result = await run(process.execPath, ["tools/seo-audit.mjs", "--url", site.origin, "--json", out, "--md", md, "--quiet", ...extra], vars);
    return { ...result, report: JSON.parse(readFileSync(out, "utf8")), markdown: readFileSync(md, "utf8") };
  } finally {
    await site.close();
  }
}

const has = (report, severity, pattern, where) =>
  report.findings.some(
    (f) => f.severity === severity && pattern.test(f.message) && (where === undefined || f.where === where),
  );

test("a healthy site passes clean", async () => {
  const { code, report } = await audit(healthySite);
  const serious = report.findings.filter((f) => f.severity !== "P3");
  assert.deepEqual(serious, [], "no P1/P2 on a healthy site");
  assert.equal(code, 0);
  assert.equal(report.pagesFetched, 3, "the .xml.gz sitemap was read");
  assert.ok(report.score.total >= 95, `SEO score ${report.score.total}`);
  assert.ok(report.geo.total >= 90, `GEO score ${report.geo.total}`);
  assert.ok(!report.geo.capped);
  const gpt = report.crawlers.find((c) => c.name === "GPTBot");
  assert.equal(gpt.allowedRoot, false, "GPTBot group resolved");
  assert.equal(report.crawlers.find((c) => c.name === "Bingbot").allowedRoot, true);
});

test("a broken site is caught on every defect", async () => {
  const { code, report } = await audit(brokenSite);
  assert.equal(code, 1, "exit 1 on P1");
  assert.ok(has(report, "P1", /blocks Bingbot/), "Bingbot block");
  assert.ok(has(report, "P1", /noindex.*X-Robots-Tag/, "/a"), "X-Robots-Tag noindex");
  assert.ok(has(report, "P1", /disallows this URL for Googlebot/, "/private/x"), "sitemap URL blocked by robots");
  assert.ok(has(report, "P1", /script\/stylesheet/, "/"), "render-critical asset blocked");
  assert.ok(has(report, "P1", /soft 404/), "soft 404 per template");
  assert.ok(has(report, "P1", /does not point back/, "/en/one"), "one-way hreflang");
  assert.ok(has(report, "P2", /redirects \(301\)/, "/old"), "sitemap lists a redirect");
  assert.ok(has(report, "P2", /which is `noindex`/, "/"), "canonical to a noindex page");
  assert.ok(has(report, "P2", /aggregateRating` is emitted with no rating count/, "/product"), "empty rating");
  assert.ok(has(report, "P3", /neither width\/height/, "/"), "data-src is not mistaken for src");
  assert.ok(report.score.total < 60);
});

test("--fail-on never keeps the exit code at 0", async () => {
  const { code } = await audit(brokenSite, ["--fail-on", "never"]);
  assert.equal(code, 0);
});

test("sitemaps are read the way Google reads them", async () => {
  const { report } = await audit(sitemapSite);
  assert.ok(has(report, "P2", /nested sitemap indexes/), "an index inside an index");
  assert.ok(has(report, "P2", /serves an HTML page/), "an HTML sitemap");
  assert.ok(has(report, "P2", /curly quotes/), "curly quotes in the XML");
  assert.ok(has(report, "P3", /no time zone offset/), "a lastmod time without a zone");
  assert.equal(report.findings.filter((f) => /no time zone offset/.test(f.message)).length, 1, "a zoned lastmod is not flagged");
  assert.equal(report.findings.filter((f) => /nested sitemap indexes/.test(f.message)).length, 1, "a top-level index is not nested");
});

test("Bing's AI preferences are read as directives, not crawler names", async () => {
  const { report } = await audit(bingAiSite);
  assert.ok(has(report, "P3", /ai-grounding:disallow` is set for Bing/, "/"), "a grounding opt-out is reported");
  assert.ok(has(report, "P1", /noindex.*X-Robots-Tag/, "/hidden"), "a noindex after `ai-training:disallow` still counts");
  assert.ok(has(report, "P3", /after 1 Mar 2027.*ai-grounding:disallow/, "/legacy"), "noarchive alone is flagged as expiring");
});

test("the server is asked as each crawler, and what it does with the user agent is reported", async () => {
  const { report } = await audit(edgeSite, [], { env: (origin) => ({ SEO_AUDIT_PSI_ENDPOINT: `${origin}/psi` }) });
  const live = Object.fromEntries(report.crawlers.map((c) => [c.name, c.live]));
  assert.match(live.GPTBot, /^403/, "GPTBot refused");
  assert.match(live.ClaudeBot, /connection dropped/, "a dropped connection is a refusal");
  assert.match(live.PerplexityBot, /^402/, "pay-per-crawl");
  assert.equal(live["OAI-SearchBot"], "200");
  assert.ok(has(report, "P3", /AI training crawler\(s\) GPTBot \(403\), ClaudeBot \(by dropping the connection\)/), "edge and robots.txt disagree, grouped (training bots: P3)");
  assert.ok(has(report, "P3", /402 Payment Required to the PerplexityBot/), "402 is a price, not a block");
  assert.ok(has(report, "P1", /`noindex` for the Googlebot user agent but not for a browser/), "UA-dependent noindex");
  assert.ok(has(report, "P2", /Bingbot user agent gets \d+ words/), "reduced page for a search crawler");
});

test("links, canonicals, robots.txt lines and field data", async () => {
  const { report } = await audit(edgeSite, ["--no-live-bots"], { env: (origin) => ({ SEO_AUDIT_PSI_ENDPOINT: `${origin}/psi` }) });
  assert.ok(has(report, "P2", /internal URL\(s\) that answer with an error: \/missing \(404\)/, "/page"), "broken internal link");
  assert.ok(has(report, "P3", /internal URL\(s\) that redirect: \/moved \(301\)/, "/page"), "internal link to a redirect");
  assert.ok(has(report, "P3", /navigate by script/, "/page"), "onclick-only link");
  assert.ok(has(report, "P3", /non-descriptive text \("read more"\)/, "/page"), "generic anchor text");
  assert.ok(has(report, "P2", /canonical points to the homepage/, "/page"), "canonical to the homepage");
  assert.ok(has(report, "P2", /comes before any `User-agent:`/), "orphan rule");
  assert.ok(has(report, "P2", /robots\.txt has no `noindex`/), "Noindex: in robots.txt");
  assert.ok(has(report, "P3", /no crawler understands \(e\.g\. "Dissallow/), "misspelt directive");
  assert.ok(has(report, "P3", /listed more than once/), "duplicate sitemap URL");
  assert.equal(report.fieldData.status, "ok");
  assert.equal(report.fieldData.CLS, 0.05);
  assert.ok(has(report, "P2", /Real users' LCP is poor: p75 5200 ms/), "poor LCP");
  assert.ok(has(report, "P3", /Real users' INP needs improvement/), "INP needs improvement");
  assert.ok(!has(report, "P3", /Real users' CLS/), "a good CLS is not reported");
  assert.equal(report.crawlers.find((c) => c.name === "GPTBot").live, null, "--no-live-bots skips the probe");
});

test("a server that refuses this tool is reported, never evaded", async () => {
  const { report } = await audit(wafSite);
  assert.equal(report.ownUserAgentRefused, 403, "the refusal is recorded");
  assert.equal(report.pagesFetched, 0, "the tool does not disguise itself to get the pages");
  assert.equal(report.findings.filter((f) => /refuses the search-engine user agent/.test(f.message)).length, 1, "every refused search crawler in one finding");
});

test("a rate-limited server is backed off from, not reported page by page", async () => {
  // Every URL answers 429 the first time it is asked, then 200: a per-client
  // rate limit the tool trips by asking quickly.
  const seen = new Map();
  const flaky = await audit((origin) => ({
    ...healthySite(origin),
    hook: (req, path) => {
      if (req.headers["user-agent"] !== undefined && !/seo-audit/.test(req.headers["user-agent"])) return null;
      const n = (seen.get(path) || 0) + 1;
      seen.set(path, n);
      return n === 1 ? [429, "text/plain", "slow down"] : null;
    },
  }), ["--no-live-bots"]);
  assert.ok(!flaky.report.findings.some((f) => /429/.test(f.message) && f.severity === "P1"), "no 429 becomes a P1");
  assert.ok(flaky.report.rateLimit.responses429 >= 3 && flaky.report.rateLimit.recoveredByRetry >= 3, "retried and recovered");
  assert.ok(flaky.report.rateLimit.delayMs.final > 0, "the gap between requests widened");
  assert.equal(flaky.report.pagesFetched, 3, "every page was still audited");
  assert.match(flaky.markdown, /\*\*Rate limiting:\*\* the server answered this tool 429/);
  assert.match(flaky.markdown, /robots\.txt was among them/);

  // Pages that stay rate-limited: one site-level finding, not one P1 each.
  const stuck = await audit((origin) => ({
    ...healthySite(origin),
    hook: (req, path) => (/^\/(en|tr)\//.test(path) ? [429, "text/plain", "slow down"] : null),
  }), ["--no-live-bots"]);
  assert.ok(!stuck.report.findings.some((f) => f.severity === "P1" && /Returned 429|returned 429/.test(f.message)), "no per-page P1");
  assert.equal(stuck.report.findings.filter((f) => /still answered this tool 429/.test(f.message)).length, 1, "one grouped finding");
  assert.ok(has(stuck.report, "P2", /2 of 3 URLs still answered this tool 429/, "(rate limiting)"));
});

test("--delay spaces every request and Retry-After is honoured", async () => {
  const arrivals = [];
  const spaced = await audit((origin) => ({
    ...healthySite(origin),
    hook: () => {
      arrivals.push(Date.now());
      return null;
    },
  }), ["--delay", "120", "--concurrency", "1", "--no-live-bots", "--no-field-data", "--links", "0", "--max", "2"]);
  assert.equal(spaced.code, 0);
  const gaps = arrivals.slice(1).map((t, i) => t - arrivals[i]);
  // Timers on shared CI machines jitter by a few tens of ms: the floor checks
  // that requests are spaced at all, the median that they follow --delay.
  const median = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)];
  assert.ok(gaps.length >= 5 && Math.min(...gaps) >= 70 && median >= 110, `gaps ${gaps.join(",")}`);

  let first = null;
  let retried = null;
  await audit((origin) => ({
    ...healthySite(origin),
    hook: (req, path) => {
      if (path !== "/" || !/seo-audit/.test(req.headers["user-agent"] || "")) return null;
      if (first === null) {
        first = Date.now();
        return [429, "text/plain", "slow down", { "retry-after": "1" }];
      }
      retried ??= Date.now();
      return null;
    },
  }), ["--no-live-bots", "--no-field-data", "--links", "0", "--max", "1"]);
  assert.ok(retried - first >= 900, `retried after ${retried - first} ms, Retry-After was 1 s`);

  const bad = await run(process.execPath, ["tools/seo-audit.mjs", "--url", "https://example.com", "--delay", "-5"]);
  assert.equal(bad.code, 2);
});

test("edge cases: no robots.txt, a locale-redirecting homepage, an unparseable canonical", async () => {
  const { report } = await audit(quirkSite);
  assert.ok(has(report, "P2", /Canonical "https:\/\/" is not a valid URL/, "/en/page"), "reported, not a crash");
  assert.ok(has(report, "P3", /AI training crawler\(s\) GPTBot \(403\)/), "with no robots.txt every crawler is allowed, and GPTBot stays an AI crawler");
  assert.ok(!report.findings.some((f) => /search-engine user agent\(s\) GPTBot/.test(f.message)), "never filed as a search engine");
  assert.ok(!report.findings.some((f) => /redirect: \/ \(30/.test(f.message)), "a link to the redirecting homepage is not a finding");

  const broken = await audit(brokenServerSite);
  assert.equal(broken.report.ownUserAgentRefused, null, "a 500 is a broken server, not a refusal of the tool");
  assert.ok(has(broken.report, "P2", /robots\.txt is an HTML page/));
  assert.ok(!broken.report.findings.some((f) => /no crawler understands/.test(f.message)), "an HTML robots.txt is one finding, not one per line");
});

test("robots.txt is read the way Google and Bing read it", async () => {
  const limited = await audit(robotsSite(429, "Too many requests"));
  assert.ok(has(limited.report, "P1", /returned 429.*server error/, "/robots.txt"), "429 is a server error, not a missing file");
  assert.equal(limited.report.robotsUnreachable, true);
  const refusing = await audit((origin) => ({
    ...robotsSite(503, "Unavailable")(origin),
    hook: (req) => (/GPTBot/.test(req.headers["user-agent"]) ? [403, "text/plain", "no"] : null),
  }));
  assert.ok(!refusing.report.findings.some((f) => /robots\.txt allows/.test(f.message)), "a robots.txt that answers 503 allows nothing");
  assert.match(refusing.markdown, /robots\.txt answered 503, so no crawler access can be resolved/);
  assert.match(refusing.markdown, /Live UA probe \(the homepage[^)]*\): [^\n]*GPTBot 403/, "the probe results are shown even with no crawler table");
  assert.equal(refusing.report.liveProbe.results.GPTBot, "403 ⛔");
  const looping = await audit((origin) => ({ ...robotsSite(200, "")(origin), redirects: { "/robots.txt": "/robots.txt" } }));
  assert.equal(looping.report.robotsUnreachable, false, "a redirect loop is not a network error");
  assert.ok(has(looping.report, "P2", /still redirects after 5 hops/, "/robots.txt"), "Google treats it as a 404");
  const chained = await audit((origin) => ({
    ...robotsSite(200, "User-agent: *\nAllow: /\n")(origin),
    redirects: { "/robots.txt": "/r1", "/r1": "/r2", "/r2": "/r3", "/r3": "/r4", "/r4": "/r5", "/r5": "/robots-real.txt" },
  }));
  assert.ok(has(chained.report, "P2", /still redirects after 5 hops/), "a 6-hop chain is past Google's limit");
  const empty = await audit(robotsSite(204, ""));
  assert.ok(has(empty.report, "P2", /returned 204, not 200, so it carries no rules/), "a 204 is not described as a 4xx");
  assert.match(empty.markdown, /robots\.txt answered 204 and carries no rules/);
  const gone = await audit(robotsSite(404, "Not found"));
  assert.ok(has(gone.report, "P2", /returned 404.*no robots\.txt/, "/robots.txt"), "other 4xx mean no rules");

  const delayed = await audit(robotsSite(200, "User-agent: *\nCrawl-delay: 20\n\nUser-agent: bingbot\nAllow: /\n"));
  assert.equal(delayed.report.crawlers.find((c) => c.name === "Bingbot").crawlDelay, 20, "Bing reads Crawl-delay from the default group too");
  assert.ok(has(delayed.report, "P3", /Crawl-delay: 20 applies to Bingbot/), "and the cap is reported");

  const aipref = await audit(robotsSite(200, "User-agent: *\nAllow: /\n\nUser-agent: __usage_ai-training\nDisallow: /\n"));
  assert.ok(!has(aipref.report, "P3", /no explicit position on AI crawlers/), "the AIPREF training token is an AI-crawler position");
  assert.equal(aipref.report.crawlers.length, 30, "30 crawlers in the access matrix");
});

test("markup is read the way a browser reads it", async () => {
  const { report } = await audit(markupSite);
  const home = report.pages.find((p) => p.path === "/");
  assert.equal(home.title, "Fish &lt;3 Chips – Five items", "references decoded once; a comment is not text");
  assert.equal(home.words, 5, "no script, style or comment text is counted, whatever its end tag looks like, and custom elements are text");
  assert.ok(!has(report, "P3", /No JSON-LD/, "/"), "JSON-LD closed by </script > is read");
  assert.ok(has(report, "P2", /does not contain this page's own subject/, "/shell"), "a subject named only inside a script is not rendered");
  const streamed = report.pages.find((p) => p.path === "/streamed");
  assert.equal(streamed.title, "Streamed page title", "<title-bar> is not the title");
});

/* A throwaway self-signed certificate for 127.0.0.1, made per run so that no
 * private key is ever committed. Skipped where openssl is not installed. */
const selfSigned = (() => {
  const dir = mkdtempSync(join(tmpdir(), "seo-audit-tls-"));
  const [key, cert] = [join(dir, "key.pem"), join(dir, "cert.pem")];
  const r = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", key, "-out", cert], { stdio: "ignore" });
  return r.status === 0 ? { key: readFileSync(key), cert: readFileSync(cert), certFile: cert } : null;
})();

test("TLS certificates are verified unless --insecure is given", { skip: !selfSigned && "openssl not available" }, async () => {
  const tls = { key: selfSigned.key, cert: selfSigned.cert };

  const strict = await audit(healthySite, [], { tls });
  assert.equal(strict.report.tlsVerified, true);
  assert.equal(strict.report.pagesFetched, 0, "a self-signed certificate is refused by default");
  assert.equal(strict.code, 1);

  const trusted = await audit(healthySite, [], { tls, env: { NODE_EXTRA_CA_CERTS: selfSigned.certFile } });
  assert.equal(trusted.report.tlsVerified, true);
  assert.equal(trusted.report.pagesFetched, 3, "trusting that one certificate works with checks still on");

  const insecure = await audit(healthySite, ["--insecure"], { tls });
  assert.equal(insecure.report.tlsVerified, false, "the report says certificates were not checked");
  assert.equal(insecure.report.pagesFetched, 3);

  const mixed = await audit(mixedSite, [], { tls, env: { NODE_EXTRA_CA_CERTS: selfSigned.certFile } });
  assert.ok(has(mixed.report, "P2", /2 script\/stylesheet\/frame URL\(s\) load over http:\/\//, "/"), "active mixed content, and an hreflang link is not counted");
  assert.ok(has(mixed.report, "P3", /1 image\/media URL\(s\) use http:\/\//, "/"), "passive mixed content");
});

test("seo-smoke passes a healthy site and fails a broken one", async () => {
  const healthy = await serve(healthySite);
  try {
    // The healthy fixture serves its sitemap as .xml.gz, so only check the rest.
    const r = await run("bash", ["tools/seo-smoke.sh", healthy.origin]);
    assert.match(r.stdout, /ok +no noindex meta on homepage/);
    assert.match(r.stdout, /ok +search crawlers are not blocked/);
    assert.match(r.stdout, /ok +Googlebot user agent → 200, indexable/);
    assert.match(r.stdout, /ok +Bingbot user agent → 200, indexable/);
  } finally {
    await healthy.close();
  }

  const edge = await serve(edgeSite);
  try {
    const r = await run("bash", ["tools/seo-smoke.sh", edge.origin]);
    assert.match(r.stdout, /FAIL Googlebot user agent is served noindex/, "noindex only for the crawler user agent");
    assert.match(r.stdout, /ok +no noindex meta on homepage/, "while the browser view is clean");
  } finally {
    await edge.close();
  }

  const waf = await serve(wafSite);
  try {
    const r = await run("bash", ["tools/seo-smoke.sh", waf.origin]);
    assert.match(r.stdout, /WARN Googlebot user agent → 403/, "a refused crawler user agent is a warning, not a failure");
  } finally {
    await waf.close();
  }

  const broken = await serve(brokenSite);
  try {
    const r = await run("bash", ["tools/seo-smoke.sh", broken.origin], { SEO_SMOKE_404_PATHS: "/ /a" });
    assert.equal(r.code, 1);
    assert.match(r.stdout, /FAIL robots\.txt blocks search crawlers/);
    assert.match(r.stdout, /FAIL \/a\/seo-smoke-nonexistent-\d+ → 200/);
  } finally {
    await broken.close();
  }

  const leak = await serve(noindexSite);
  try {
    const r = await run("bash", ["tools/seo-smoke.sh", leak.origin]);
    assert.match(r.stdout, /FAIL homepage carries a noindex robots meta tag/, "content-first attribute order");
  } finally {
    await leak.close();
  }
});
