#!/usr/bin/env bash
#
# seo-smoke — the deploy tripwire.
#
# `seo-audit.mjs` is the thorough pass you run deliberately. This is the ten-second
# one you wire into the deploy, after the swap, on every release. It catches the
# regressions no browser shows you: a staging `noindex` that shipped, a robots.txt
# that came back empty, a template that started answering 200 for URLs that do not
# exist, a canonical that stopped rendering.
#
#   bash tools/seo-smoke.sh https://example.com
#   bash tools/seo-smoke.sh http://localhost:3000
#
# Exit 1 on any failure, so a deploy script can stop on it.
#
# There is deliberately no `set -o pipefail` here. `grep -q` exits as soon as it
# matches, which closes the pipe and makes curl return 23 — pipefail would count
# that success as a failure. This has bitten people; leave it as it is.

set -u

BASE="${1:-http://localhost:3000}"
BASE="${BASE%/}"
fail=0

pass() { printf '  ok   %s\n' "$1"; }
bad()  { printf '  FAIL %s\n' "$1"; fail=1; }
warn() { printf '  WARN %s\n' "$1"; }

status() {
  curl -s -o /dev/null -w '%{http_code}' -m 15 -A 'seo-smoke' "$1" 2>/dev/null
}

# Expect a specific status code from a path.
check() {
  local path="$1" want="${2:-200}" got
  got=$(status "$BASE$path")
  if [ "$got" = "$want" ]; then pass "$path → $got"; else bad "$path → $got (expected $want)"; fi
}

body() {
  curl -s -m 15 -A 'seo-smoke' "$BASE$1" 2>/dev/null
}

echo "seo-smoke → $BASE"

# ── The files that must exist ────────────────────────────────────────────────
echo "infrastructure"
check /robots.txt
check /sitemap.xml
check /

# ── Production must not carry a noindex ──────────────────────────────────────
# This is the single most expensive regression in this list and the one most
# likely to reach production unnoticed, because nothing about the page looks
# different.
echo "indexability"
# Either attribute order, single or double quotes, the googlebot/bingbot-scoped
# meta, and the X-Robots-Tag header — a noindex can arrive by any of them.
if body / | tr '\n' ' ' | grep -oiE '<meta[^>]+>' \
  | grep -iE "name=[\"']?(robots|googlebot|bingbot)([\"' />]|$)" | grep -qiE 'noindex|[\"'"'"' ,]none[\"'"'"' ,]'; then
  bad "homepage carries a noindex robots meta tag"
else
  pass "no noindex meta on homepage"
fi
if curl -s -D - -o /dev/null -m 15 -A 'seo-smoke' "$BASE/" 2>/dev/null | grep -i '^x-robots-tag:' | grep -qiE 'noindex|none'; then
  bad "homepage sends X-Robots-Tag: noindex"
else
  pass "no X-Robots-Tag noindex on homepage"
fi

# `Disallow: /` only matters in the group that applies to search crawlers —
# Google and Bing (Bing also feeds DuckDuckGo, Yahoo and Copilot; docs/18).
# Blocking GPTBot or Google-Extended outright is a deliberate AI-training policy
# (docs/10) and flagging it would train people to ignore this script.
if body /robots.txt | awk '
  BEGIN { IGNORECASE = 1; relevant = 0; blocked = 0 }
  { sub(/#.*/, ""); gsub(/\r/, "") }
  /^[[:space:]]*[Uu]ser-[Aa]gent:/ {
    agent = tolower($2)
    if (started) { relevant = 0; started = 0 }
    if (agent == "*" || agent == "googlebot" || agent == "bingbot" || agent == "msnbot") relevant = 1
    next
  }
  /^[[:space:]]*[Dd]isallow:/ {
    started = 1
    path = $2
    if (relevant && path == "/") blocked = 1
    next
  }
  END { exit blocked ? 0 : 1 }
'; then
  bad "robots.txt blocks search crawlers site-wide with 'Disallow: /'"
else
  pass "search crawlers are not blocked site-wide"
fi

if body /robots.txt | grep -qi '^[[:space:]]*Sitemap:'; then
  pass "robots.txt advertises a sitemap"
else
  bad "robots.txt has no Sitemap: line"
fi

# ── What the search crawlers' user agents are served ─────────────────────────
# A deploy can change what a *crawler* gets without changing what a browser gets:
# a new WAF rule, bot middleware, a dynamic-rendering branch. A noindex served
# only to a crawler user agent is always a bug, so it fails. A refused status is
# only a warning: a WAF refusing a spoofed Googlebot from this machine's IP is
# doing its job; confirm with the engine's URL inspection (docs/12).
echo "crawler user agents"
# noindex that applies to one crawler: the robots meta, that crawler's own meta
# (not googlebot-news), and X-Robots-Tag values that are unscoped or scoped to it.
noindex_for() {
  local lname="$1" hdr="$2" html="$3"
  if tr '\n' ' ' < "$html" | grep -oiE '<meta[^>]+>' \
    | grep -iE "name=[\"']?(robots|$lname)([\"' />]|$)" | grep -qiE 'noindex|[\"'"'"' ,]none[\"'"'"' ,]'; then
    return 0
  fi
  grep -i '^x-robots-tag:' "$hdr" | sed 's/^[^:]*:[[:space:]]*//' | tr -d '\r' | awk -v bot="$lname" '
    BEGIN { found = 1 }
    {
      scope = "*"
      n = split($0, parts, ",")
      for (i = 1; i <= n; i++) {
        token = tolower(parts[i]); gsub(/^[ \t]+|[ \t]+$/, "", token)
        if (match(token, /^[a-z][a-z0-9_-]*[ \t]*:/)) {
          name = token; sub(/[ \t]*:.*/, "", name)
          if (name !~ /^(max-snippet|max-image-preview|max-video-preview|unavailable_after)$/) {
            scope = name; sub(/^[^:]*:[ \t]*/, "", token)
          }
        }
        if ((scope == "*" || scope == bot) && (token == "noindex" || token == "none")) found = 0
      }
    }
    END { exit found }'
}
tmp_h=$(mktemp) tmp_b=$(mktemp)
for bot in \
  "googlebot|Googlebot|Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)" \
  "bingbot|Bingbot|Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm) Chrome/143.0.0.0 Safari/537.36"; do
  lname="${bot%%|*}"; rest="${bot#*|}"; name="${rest%%|*}"; ua="${rest#*|}"
  code=$(curl -s -D "$tmp_h" -o "$tmp_b" -w '%{http_code}' -m 15 -A "$ua" "$BASE/" 2>/dev/null)
  if [ "$code" != "200" ]; then
    warn "$name user agent → ${code:-no response} (a browser-like request got $(status "$BASE/")); confirm the real $name gets through"
  elif noindex_for "$lname" "$tmp_h" "$tmp_b"; then
    bad "$name user agent is served noindex"
  else
    pass "$name user agent → 200, indexable"
  fi
done
rm -f "$tmp_h" "$tmp_b"

# ── Canonical and structured data still render ───────────────────────────────
echo "metadata"
if body / | grep -qi 'rel="canonical"'; then
  pass "homepage has a canonical"
else
  bad "homepage canonical missing"
fi

if body / | grep -qi 'application/ld+json'; then
  pass "homepage has JSON-LD"
else
  bad "homepage JSON-LD missing"
fi

# ── 404s, per template ───────────────────────────────────────────────────────
# Per template, not once. A `loading.tsx` (or any Suspense boundary) added above
# one segment turns that whole template's 404 into a 200 shell, and there is no
# visible symptom — see docs/13.
#
# Set SEO_SMOKE_404_PATHS to your own templates:
#   SEO_SMOKE_404_PATHS="/blog /products /users" bash tools/seo-smoke.sh https://…
echo "404 handling"
NONCE="seo-smoke-nonexistent-$$"
for prefix in ${SEO_SMOKE_404_PATHS:-/}; do
  prefix="${prefix%/}"
  check "$prefix/$NONCE" 404
done

# ── Optional extras, only checked when they exist ────────────────────────────
echo "optional"
for path in /feed.xml /llms.txt; do
  code=$(status "$BASE$path")
  case "$code" in
    200) pass "$path → 200" ;;
    404) printf '  --   %s not present\n' "$path" ;;
    *)   bad "$path → $code" ;;
  esac
done

echo
if [ "$fail" -eq 0 ]; then
  echo "seo-smoke: all checks passed"
else
  echo "seo-smoke: FAILURES — do not consider this deploy healthy"
fi
exit "$fail"
