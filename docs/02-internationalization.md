# 02 — Internationalization (Multilingual / Multi-Regional)

## How Google decides a page's language

- ⚠️ Google determines language **from the visible content only**. It does **not** use the `lang` attribute, the URL, or `hreflang` to *detect* language. (`lang`/`hreflang` are for accessibility and matching, not detection.)

## URL strategy — pick one

| Strategy | Example | Notes |
|---|---|---|
| ccTLD | `example.de` | Strong geo signal, costly |
| Subdomain | `de.example.com` | Flexible |
| Subdirectory | `example.com/de/` | Usually the most practical |
| URL parameter | `example.com?lang=de` | ❌ Not recommended for locale |

## hreflang

- ✅ Use `hreflang` so Search serves the right language/region version. Provide it via HTML `<link rel="alternate" hreflang>`, HTTP `Link` headers (for non-HTML), **or** XML sitemap `xhtml:link`.
- ✅ **Bidirectional & self-referential:** every version must list **itself** and **all** other versions. If page A links to B but B doesn't link back to A, **Google ignores the annotations**.
- **How to verify (for an AI agent, not just eyeballing one page):** pick a representative page, collect its full hreflang set, then open each linked locale URL in turn and confirm its own hreflang set lists the original URL back — treat this as a template check (verify it once per locale-template, not on every single page) and flag any locale whose reciprocity breaks.
- ✅ Codes: ISO 639-1 language + optional ISO 3166-1 Alpha-2 region (`en`, `en-GB`, `de-CH`, `zh-Hans`). A region code **cannot** stand alone. `UK`, `EU`, `UN` are invalid.
- ✅ URLs must be **fully qualified** (include `https://`), not protocol-relative or root-relative.
- ✅ Add `x-default` for the fallback when no language matches.

## Redirects & adaptation

- ❌ **Don't auto-redirect** users between language versions by IP/`Accept-Language` — it can block users and crawlers from reaching versions. Offer a banner/selector instead.
- ⚠️ IP-based content adaptation is discouraged as unreliable. For locale-adaptive pages, Google may not crawl/index all locale variants.

## Accented characters

- ✅ No need to duplicate pages for spellings with and without diacritics (`Mexico` / `México`, `Istanbul` / `İstanbul`): "Google Search considers pages using either form, applying language-specific rules based on the searcher's language settings." Write the form that is correct for the page's language.

## Duplicate regional content

- For similar content across regional URLs, combine `rel="canonical"` **with** `hreflang` to serve the correct regional/language URL.

## Sources
- Managing multi-regional sites (accented characters, Dec 2026) — https://developers.google.com/search/docs/specialty/international/managing-multi-regional-sites#multilingual
- Localized versions (hreflang) — https://developers.google.com/search/docs/specialty/international/localized-versions
