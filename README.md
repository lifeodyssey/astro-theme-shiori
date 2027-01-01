# Shiori (栞) · `astro-theme-shiori`

A quiet, editorial, trilingual (`zh` / `en` / `ja`) Astro blog theme — usable both as a standalone Astro template **and** as an installable npm package for content-only repositories.

Powering [zhenjia.dev](https://zhenjia.dev).

## What's different from upstream

Originally forked from [astro-theme-retypeset](https://github.com/radishzzz/astro-theme-retypeset) by [@radishzzz](https://github.com/radishzzz) (MIT), Shiori adds npm package consumption so you can keep your content in a separate repository and pull the theme via `pnpm install`, while the standalone clone-and-edit workflow still works unchanged.

| Use case | Approach |
|----------|----------|
| Personal blog, all in one repo | Fork & clone |
| Content repo + reusable theme | Install `astro-theme-shiori` as a dependency |

Additional capabilities: trilingual content support (`zh` / `en` / `ja`) with `.en.md` / `.ja.md` filename convention, editorial paper-and-vermilion Open Graph card generator (with per-entry `ogImage` override), reading-position return across paginated lists and timeline, tag URL encoding (so tags like `CI/CD` work), legacy Hexo `abbrlink` redirects, and agent-ready documentation.

## Features

- Built with Astro 7 and UnoCSS
- SEO, Sitemap, OpenGraph (CanvasKit editorial cards + frontmatter `ogImage` override), RSS/Atom, MDX, LaTeX, Mermaid, TOC
- i18n with route-level language switching and per-language tagline / collection-intro overrides
- Light / Dark mode with view transitions
- Pagefind full-text search & optional Cloudflare AI Search
- Responsive, typography-first three-page reading layout
- Folder-based content collections — drop a new folder under `content/` and get list + detail routes automatically
- Agent-ready — ships `AI_USAGE.md` and `skill/SKILL.md`, and auto-generates `/llms.txt` + `/llms-full.txt` at build time

## Usage A — Standalone (fork & clone)

```bash
git clone https://github.com/lifeodyssey/astro-theme-shiori.git
cd astro-theme-shiori
pnpm install
pnpm dev
```

Edit `shiori.config.yaml` (or `default-config.yaml`) for site settings. Put markdown in `content/{posts,notes,journals}/`. Build with `pnpm build`.

## Usage B — As an npm package

Set up a minimal Astro project that consumes `astro-theme-shiori` (or clone the starter template at [`lifeodyssey/shiori-starter`](https://github.com/lifeodyssey/shiori-starter)). One install, one YAML, one line of Astro config.

```jsonc
// package.json
{
  "name": "my-blog",
  "type": "module",
  "scripts": {
    "dev": "astro dev",
    "build": "astro build"
  },
  "dependencies": {
    "astro": "^7.5.3",
    "astro-theme-shiori": "^0.5.0"
  }
}
```

```ts
import shiori from 'astro-theme-shiori/integration'
// astro.config.ts
import { defineConfig } from 'astro/config'

export default defineConfig({
  integrations: [shiori()],
})
```

```yaml
# shiori.config.yaml — at project root. Any subset of keys; the rest fall back to defaults.
site:
  title: My Blog
  subtitle:
    en: A journey through ideas
    zh: 一段关于想法的旅程
    ja: アイデアの旅
  author: Your Name
  url: https://your-domain.com
global:
  locale: en
  moreLocales: [] # for multilingual sites add e.g. [zh, ja]
og:
  # Optional transparent brand wordmark PNG for the OG card's right spine.
  # When omitted, the right spine renders site.title in serif typography.
  brandImage: ''
footer:
  links:
    - name: RSS
      url: /atom.xml
  startYear: 2024
collections:
  notes:
    intro:
      en: My notes
      zh: 我的笔记
      ja: 私のノート
  journals:
    intro:
      en: Personal diary entries
      zh: 个人日记
      ja: 個人的な日記
```

```ts
// src/content.config.ts
export { collections } from 'astro-theme-shiori/content-config'
```

Then put markdown directly in your repo:

```text
content/
├── posts/
│   ├── article.md          (zh, default)
│   ├── article.en.md       (English)
│   └── article.ja.md       (Japanese)
├── notes/
└── journals/
```

Build:

```bash
pnpm install
pnpm build  # → dist/
```

### What the integration does

- Loads `default-config.yaml`, deep-merges your `shiori.config.yaml` (with a deprecated read-only fallback to `retypeset.config.yaml` for smooth upgrades), and validates the result with Zod. The merged config is exposed via `virtual:shiori/config`.
- Drives Astro's top-level config from the same YAML: `site`, `base`, `build.format`, `trailingSlash`, `prefetch`, `i18n`, and `image.domains`.
- Registers UnoCSS, MDX, partytown (when `seo.umamiAnalyticsID` is configured), sitemap, and pagefind automatically.
- Injects all theme routes (`posts/[slug]`, `tags/[tag]`, RSS/Atom, OG images, `robots.txt`, `/llms.txt`, `/llms-full.txt`, etc.) via Astro's `injectRoute` API.
- Preserves your project's `publicDir`, supplying missing theme defaults without overwriting consumer files.

### Open Graph cards & two-tier `ogImage`

Shiori supports a two-tier Open Graph image workflow:

1. **Tier 1 (Explicit per-entry override)**: set `ogImage` in frontmatter to a root-relative path (`/images/custom-cover.png`) or an `https://` URL. `og:image` and `twitter:image` emit that image directly.
2. **Tier 2 (Automatic editorial card)**: when `ogImage` is unset, `astro build` renders a `1200×630` CanvasKit editorial card with serif headlines (`Literata` + `Noto Serif SC`), monospace metadata (`IBM Plex Mono`), a strict 126px bottom safe zone for X/Twitter overlays, and your configured `og.brandImage` (or `site.title` typographic fallback).

Generated PNGs are cached by SHA-256 content hash in `.astro/og-cache`.

- **Override cache location**: pass `shiori({ ogCacheDir: '.cache/og' })` in `astro.config.ts` (or `ogCacheDir: false`), or set `SHIORI_OG_CACHE_DIR` at build time (`SHIORI_OG_CACHE_DIR=false` disables caching).
- **Persist across CI builds**:

```yaml
- name: Cache Open Graph images
  uses: actions/cache@v4
  with:
    path: .astro/og-cache
    key: og-cache-${{ runner.os }}-${{ hashFiles('pnpm-lock.yaml', 'shiori.config.yaml', 'public/icons/og-brand.png') }}-${{ github.sha }}
    restore-keys: |
      og-cache-${{ runner.os }}-${{ hashFiles('pnpm-lock.yaml', 'shiori.config.yaml', 'public/icons/og-brand.png') }}-
      og-cache-${{ runner.os }}-
```

### Configuration reference

The full schema lives in [`src/config-schema.ts`](./src/config-schema.ts) and the defaults in [`default-config.yaml`](./default-config.yaml). Top-level groups: `site`, `color`, `global`, `comment`, `seo`, `search`, `askAi`, `footer`, `og`, `preload`, `collections`, `poems`.

### Folder-based collections

Drop any folder under `content/` (e.g. `content/tech/`) and the integration auto-discovers it, generating `/tech` and `/tech/<slug>`. Folders prefixed with `_` or `.` are ignored.

### Giscus comments & CORS headers

When `comment.enabled: true` is configured with `comment.giscus`, serve `/giscus/*` with `Access-Control-Allow-Origin: https://giscus.app` in your static host headers (`public/_headers`).

## For AI agents

- **[`AI_USAGE.md`](./AI_USAGE.md)** — authoritative reference for every `shiori.config.yaml` key and frontmatter field.
- **[`skill/SKILL.md`](./skill/SKILL.md)** — Claude Skill for configuring and authoring `astro-theme-shiori` blogs.
- **`/llms.txt` + `/llms-full.txt`** — auto-generated at build time.

## Credits

Originally forked from [astro-theme-retypeset](https://github.com/radishzzz/astro-theme-retypeset) by [@radishzzz](https://github.com/radishzzz), licensed under the MIT License. Upstream inspirations:

- [Typography](https://github.com/moeyua/astro-theme-typography)
- [Fuwari](https://github.com/saicaca/fuwari)
- [Redefine](https://github.com/EvanNotFound/hexo-theme-redefine)
- [AstroPaper](https://github.com/satnaing/astro-paper)
- [heti](https://github.com/sivan/heti)
- [EarlySummerSerif](https://github.com/GuiWonder/EarlySummerSerif)

## License

MIT (see [`LICENSE`](./LICENSE)).
