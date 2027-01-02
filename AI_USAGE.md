# AI usage handbook — astro-theme-shiori

A word-for-word reference for AI coding assistants building a blog with
`astro-theme-shiori` (Shiori / 栞). Every config key and frontmatter field below is taken
verbatim from `src/config-schema.ts` and `src/content.config.ts`. Do not
invent keys or fields that are not listed here — the config is validated with
Zod at build time and unknown nesting will surface as an error.

If you are a non-developer who just wants a site, start from
[astro-theme-shiori](https://github.com/lifeodyssey/astro-theme-shiori).

---

## 1. Setup (consume as an npm package)

A consumer repo needs exactly three things at its root:

`package.json`
```json
{
  "type": "module",
  "dependencies": {
    "astro": "^7.5.3",
    "astro-theme-shiori": "^0.4.2"
  }
}
```

`astro.config.ts`
```ts
import shiori from 'astro-theme-shiori/integration'
import { defineConfig } from 'astro/config'

export default defineConfig({
  site: 'https://your-domain.dev',
  integrations: [shiori()],
})
```

`shiori.config.yaml` — any subset of the keys in section 2; everything
omitted falls back to the theme's `default-config.yaml`.

Then put markdown under `content/` (section 3) and run `pnpm install && pnpm dev`.

The integration loads `default-config.yaml`, deep-merges your
`shiori.config.yaml` on top, validates with Zod, and exposes the result to
the theme via the virtual module `virtual:shiori/config`. It also injects
all routes (posts, notes, journals, tags, categories, search, timeline, RSS,
OG images, `robots.txt`, `llms.txt`) — you write content, not pages.

---

## 2. Full config reference (`shiori.config.yaml`)

Types and defaults are authoritative. `LocalizedString` means **either** a
single string (applied to every language) **or** a per-language map keyed by
locale code.

### `site` (required: `title`, `author`, `url`)
| key | type | default | notes |
|---|---|---|---|
| `title` | string | `Shiori` | site title |
| `subtitle` | LocalizedString | `''` | tagline |
| `description` | LocalizedString | `'A quiet, typography-first multilingual blog built with Astro and Shiori.'` | SEO + RSS |
| `i18nTitle` | boolean | `false` | fall back to built-in per-language title/subtitle/description when unset or default; explicit `site.title` always wins |
| `author` | string | `Shiori Author` | |
| `url` | string (URL) | `https://example.com` | canonical, no trailing slash |
| `base` | string | `/` | only change when served from a subpath |
| `favicon` | string | `/icons/favicon.svg` | svg/png/ico |

### `color` — `mode: light | dark | auto` (default `light`)
`color.light` and `color.dark` each require `primary`, `secondary`,
`background`, `highlight`. Values are CSS colors (the defaults use `oklch(...)`).

### `global`
| key | type | default |
|---|---|---|
| `locale` | one of `de en es fr ja ko pl pt ru zh zh-tw` | `zh` |
| `moreLocales` | array of locale codes (exclude the default) | `[en, ja]` |
| `fontStyle` | `sans \| serif` | `serif` |
| `dateFormat` | `YYYY-MM-DD \| MM-DD-YYYY \| DD-MM-YYYY \| MMM D YYYY \| D MMM YYYY` | `YYYY-MM-DD` |
| `toc` | boolean | `true` |
| `katex` | boolean | `true` |
| `reduceMotion` | boolean | `false` |

### `comment` (optional, `enabled: false`)
Providers: `giscus` (`repo`, `repoId`, `category`, `categoryId`, `mapping`,
`strict`, `reactionsEnabled`, `emitMetadata`, `inputPosition`), `twikoo`
(`envId`), `waline` (`serverURL`, `emoji`, `search`, `imageUploader`).

### `seo` (optional)
`twitterID`; `verification.{google,bing,yandex,baidu}`; `googleAnalyticsID`
(G-XXXXXXXXXX, not UA-*); `filterGaCrawler` (boolean, default `false` — guards
the existing GA4 `<script>` block to skip Cloudflare AI Search and headless
crawler UAs); `umamiAnalyticsID`; `cloudflareAnalyticsToken`;
`follow.{feedID,userID}`;
`person.{name,alternateName[],description,jobTitle,email,image,knowsAbout[],alumniOf[],worksFor,sameAs[]}`
(JSON-LD Person; `name` overrides `site.author`, `image` may be site-relative);
`llms.featured` (array of post slugs; empty = all default-locale posts in
`/llms.txt` and `/llms-full.txt`).

### `search` (optional)
| key | type | default | notes |
|---|---|---|---|
| `provider` | `pagefind \| ai-search` | `pagefind` | search modal backend |
| `aiSearch.endpoint` | string (http/https URL) | `''` | Cloudflare AI Search public endpoint base URL (trailing slash stripped) |
| `aiSearch.maxResults` | integer 1–50 | `8` | max normalized results displayed |
| `aiSearch.timeoutMs` | integer 500–60000 | `5000` | request timeout before silent Pagefind fallback |
| `aiSearch.fallbackToPagefind` | boolean | `true` | silently fall back to Pagefind on error/timeout/429 |
| `aiSearch.fallbackOnEmpty` | boolean | `true` | silently fall back to Pagefind when 0 usable results remain |
| `aiSearch.mcpInLlmsTxt` | boolean | `false` | append `${endpoint}/mcp` to `/llms.txt` and localized `llms.txt` |

### `askAi` (optional, default off)
| key | type | default | notes |
|---|---|---|---|
| `enabled` | boolean | `false` | when `false`, emits zero DOM, zero CSS, and zero client JS |
| `endpoint` | string (http/https URL) | `''` | optional override; defaults to `search.aiSearch.endpoint` |
| `timeoutMs` | integer 1000–120000 | `15000` | `/chat/completions` timeout |

### `footer`
`links`: array of `{ name, url }`. `startYear`: integer (first-published year).

### `og` (optional)
| key | type | default | notes |
|---|---|---|---|
| `brandImage` | string | `''` | optional transparent wordmark PNG under `public/` (e.g. `/icons/og-brand.png`); falls back to `site.title` |

### `preload` (optional)
`imageHostURL`, `customGoogleAnalyticsJS`, `customUmamiAnalyticsJS`.

### `collections`
Map keyed by collection name. Each value: `{ enabled?: boolean (default
true), intro?: { <locale>: string } }`. Built-ins `posts`, `notes`,
`journals` are always candidates; disable one with `enabled: false`. Any
extra top-level folder under `content/` becomes its own collection
automatically (section 4).

### `poems` (optional)
Map keyed by locale → array of `{ id, title, author, lines: string[] }`. The
right-rail marginalia pool; `id` must be stable (used for per-visitor
dedupe in localStorage).

---

## 3. Content placement & frontmatter

Put markdown directly under the collection folder. **Translations share one
slug and live in the same folder, distinguished only by filename suffix:**

| language | filename | example |
|---|---|---|
| default locale | `slug.md` | `my-post.md` |
| English | `slug.en.md` | `my-post.en.md` |
| Japanese | `slug.ja.md` | `my-post.ja.md` |

Folders: `content/posts/`, `content/notes/`, `content/journals/` (journals are
single-language by convention). The URL is `/posts/<slug>` (or
`/<lang>/posts/<slug>` for non-default languages); all language versions of a
post share the same `slug`.

### Post / note frontmatter (from `content.config.ts`)
| field | type | default | notes |
|---|---|---|---|
| `title` | string | `''` | **no title ⇒ the entry is treated as a draft** |
| `published` | date | — | preferred date field |
| `date` | date | — | Hexo alias; mapped to `published` if `published` absent |
| `updated` | date | — | |
| `description` | string | `''` | |
| `ogImage` | string | — | optional Tier-1 custom OG image (`/images/...` or `https://...`); falls back to `/og/...png` |
| `tags` | string \| string[] | `[]` | a `/` in a tag is URL-encoded (e.g. `CI/CD`) |
| `categories` | string \| string[] | `[]` | user-facing category (e.g. `实用工具`) |
| `draft` | boolean | `false` | excluded from production build |
| `pin` | integer 0–99 | `0` | higher pins to top |
| `toc` | boolean | inherits `global.toc` | |
| `lang` | `'' \| <locale>` | `''` | `''` = universal/default; usually set per file |
| `slug` | `[a-zA-Z0-9-]+` | `''` | **takes priority over `abbrlink`**; decides the URL |
| `abbrlink` | `[a-zA-Z0-9-]*` | `''` | Hexo legacy permalink |
| `copyright` | boolean | `true` | |
| `mathjax` | boolean | `false` | |
| `password` | string | — | |

Unknown frontmatter keys pass through (Hexo migration tolerance), but do not
rely on them rendering.

Example:
```markdown
---
title: How I wired Headroom and cc-switch together
slug: headroom-cc-switch-coexist
tags:
  - Claude Code
  - LLM
categories: 实用工具
date: 2026-06-16 16:30:00
lang: zh
---

Body in markdown. KaTeX and a table of contents are on by default.
```

---

### Standalone HTML and public assets (experimental)

Requires Astro 7 and Node.js 22.18.0 or newer.

Place a complete HTML document in the consumer's `src/pages/experiments/demo.html` to serve `/experiments/demo`. Place companion assets in the consumer's `public/experiments/` and reference their public URLs, including the configured base for subpath hosting. A custom Astro `publicDir` is supported. The theme keeps its own assets separately and supplies missing defaults; consumer public files win. Conflicts between theme assets and generated routes fail the build and must be resolved explicitly.

HTML pages retain their own styles and JavaScript, but still pass through Astro and HTML compression. They are not automatically collection entries or RSS items. Routes under `/experiments` and `/experiments/*` (including localized variants) are excluded from `sitemap-0.xml` automatically; `data-pagefind-ignore="all"` on `<body>` excludes content from Pagefind, while `noindex` asks search engines not to index a page. Publish only owner-reviewed, trusted HTML because scripts run on the site's origin. Do not store personal pages inside `node_modules/astro-theme-shiori` or the reusable theme repository.

The integration configures the unified Markdown processor for Astro 7; consumers do not need their own `markdown.processor` setup to preserve the theme's remark/rehype plugins.

## 4. Folder-based collections

Drop any URL-safe folder under `content/` — e.g. `content/tech/` — and the
integration auto-discovers it: `/tech` becomes the list page and
`/tech/<slug>` the detail pages. No code change. Rules:

- The folder name (verbatim) is both the collection name and the URL segment;
  it must match `[a-zA-Z0-9][a-zA-Z0-9-]*` or it is skipped with a warning.
- Folders prefixed with `_` or `.` are ignored — use `content/_drafts/` for
  in-progress material.
- Opt a folder out with `collections.<name>.enabled: false`; give it a
  per-language tagline with `collections.<name>.intro.{zh,en,ja}`.

---

## 5. Common recipes

**Add a third language (e.g. Korean):** set `global.moreLocales: [en, ja, ko]`.
Then add `slug.ko.md` files. Per-language config strings (`site.subtitle`,
`collections.*.intro`) accept a `ko:` entry.

**Custom brand colors:** override `color.light`/`color.dark` with your four
CSS colors each; keep `mode` as `auto` to follow the OS.

**Add a visible image caption (v0.2.0+):** use Markdown title syntax
`![Alt text for screen readers](https://example.com/img.png "Visible caption")`.
Plain `![Alt text](url)` no longer renders a `<figcaption>` (breaking change in
`0.2.0`); legacy leading `_` in `![_Alt text](url)` is stripped automatically.

**Turn on giscus comments:** `comment.enabled: true` and fill
`comment.giscus.{repo,repoId,category,categoryId}`. The theme serves Giscus
stylesheets from `${site.url}${base}/giscus/theme-{light,dark}.css` (falling
back to Giscus built-in `light`/`dark` themes on non-HTTPS local dev origins).
Because `https://giscus.app` fetches custom CSS cross-origin, configure your
static host to send `Access-Control-Allow-Origin: https://giscus.app` for
`/giscus/*` (for example in `public/_headers` on Cloudflare Pages or Netlify):

```text
/giscus/*
  Access-Control-Allow-Origin: https://giscus.app
```

**Pin a post:** `pin: 1` (or higher) in its frontmatter.

**Mark foreign-language passages (WCAG 2.2 SC 3.1.2):** wrap block quotes or multi-line passages in a `:::lang[<code>]` (or `:::lang{lang="<code>"}`) container directive — which also works inside blockquotes — and inline phrases in `:lang[phrase]{lang="<code>"}`:

```markdown
:::lang[ja]
> 「子供の頃、天井の模様がおばけに見えたりしなかった？」
:::

We visited :lang[京都]{lang="ja"} last spring.
```

Language codes are validated against BCP 47 syntax (e.g. `en`, `ja`, `zh`, `zh-CN`, `zh-TW`) and normalized (such as `zh-tw` → `zh-TW`). Invalid or empty codes emit a build warning without outputting raw HTML or extra attributes.

---

## 6. HARD RULES for AI code generation

1. Do **not** invent config keys. Every key you write in
   `shiori.config.yaml` must appear in section 2.
2. Do **not** invent frontmatter fields. Use only section 3 (extra keys are
   tolerated but ignored).
3. `slug` and `abbrlink` accept **only** `[a-zA-Z0-9-]`. No spaces, slashes,
   or non-ASCII. When both are set, `slug` wins.
4. A post with no `title` becomes a draft and will not publish. Always set a
   title for content you want live.
5. Translations are **same folder, same slug, suffixed filename**
   (`x.md` / `x.en.md` / `x.ja.md`). Never create per-language subfolders.
6. Do **not** add a `description` frontmatter field unless asked — this
   author removed it from all posts (it is still schema-valid, just unused).
7. `moreLocales` must **not** include the default `locale`.
8. Do not hand-write pages/routes for posts, tags, RSS, `llms.txt`, etc. — the
   integration injects them. You only write `content/` and config.
9. Locale codes are limited to `de en es fr ja ko pl pt ru zh zh-tw`.
10. `base` stays `/` unless the site is genuinely served from a subpath.

---

## 7. Minimal boilerplate

A complete consumer repo:

```
my-blog/
├── package.json            # deps: astro + astro-theme-shiori (section 1)
├── astro.config.ts         # integrations: [shiori()]
├── shiori.config.yaml      # site.title / author / url at minimum
└── content/
    └── posts/
        └── hello-world.md  # title + slug + date + lang
```

`shiori.config.yaml` (smallest useful):
```yaml
site:
  title: My Blog
  author: Me
  url: https://my-blog.dev
global:
  locale: en
  moreLocales: []
```

`content/posts/hello-world.md`:
```markdown
---
title: Hello world
slug: hello-world
date: 2026-06-16
lang: en
---

First post.
```

Then: `pnpm install && pnpm dev`. The built site exposes `/llms.txt` and
`/llms-full.txt` automatically.
