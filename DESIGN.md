# Design contract: continuous reading

This is the design reference for the approved three-page local candidate (2026-12-30). It supersedes the earlier yellow-marker visual direction. The package and site names, public URLs, article content, and OG card pipeline are unchanged. Keep `DESIGN_PROMPT.md` aligned with this document.

## Principles

1. White paper and a restrained red reading mark. The content carries the page; decoration must not compete with paragraphs or data.
2. A handwritten Life Odyssey signature remains in the desktop right rail. There are no margin-note cards.
3. Home, the full article, and the continuous timeline form one reading journey. Return to the actual source page, year, item, viewport offset, and keyboard focus.
4. Chinese, Japanese, and English use their own serif stacks and natural wrapping. Every home entry has the same title size and a readable summary; there is no featured title scale.
5. The outline moves with available width. A mobile bottom dock exists only when there is a usable, enabled TOC. Finding a sentence in this article works independently.

## Color and tokens

The existing configurable background, primary, secondary, muted, and highlight roles remain the public palette interface. `src/styles/global.css` maps them to reading aliases; do not add a second competing theme configuration. Consumer overrides still win.

| Role | Light default | Dark default |
| --- | --- | --- |
| Paper | `#fcfcfa` | `#191a1b` |
| Main ink | `#181918` | `#f0f0ec` |
| Body copy | `#303130` | `#d6d7d4` |
| Secondary text | `#60615f` | `#aaaca9` |
| Active link / outline | `#b3281d` | `#ff8879` |
| Code / inset surface | `#efefec` | `#292a2b` |
| Decorative rule | `#dedfda` | `#38393a` |

The pale rule is decorative, not the sole boundary or state signal of an interactive control. Focus and necessary control outlines use a stronger text/accent role. Article matches use the configurable pale-red marker with main-ink characters; the selected result also has a non-color indicator. Required body text contrast is 4.5:1 and necessary UI/focus contrast is 3:1.

Shared tokens: column `42rem` (672px), right rail `14rem` (224px), desktop top space `5rem`, title/meta gap `.875rem`, paragraph gap `1.25rem`, touch target `2.75rem`, icon `1.25rem`, mobile TOC dock `3.25rem` plus `env(safe-area-inset-bottom)`. Code corners are 3px. Panel entry is 140ms with `cubic-bezier(.22,1,.36,1)`; focus transition is 150ms. Respect the existing reduced-motion preference.

## Typography

Font roles live in `src/styles/font.css`; do not download new fonts during rendering.

| Role | Stack | Desktop size / leading | Mobile size / leading |
| --- | --- | --- | --- |
| Chinese body | Literata, Noto Serif SC, Songti SC, STSong, Georgia, serif | 19px / 1.92 | 17px / 1.88 |
| Japanese body | Source Serif 4, Noto Serif JP, Hiragino Mincho ProN, Yu Mincho, Georgia, serif | 19px / 1.92 | 17px / 1.88 |
| English body | Iowan Old Style, Georgia, serif | 21px / 1.64 | 19px / 1.62 |
| Signature | Snell Roundhand, bundled Snell-Black, Zapfino, Georgia, serif | 36px / 1.25 | fits one line at default size |
| Controls | system UI with CJK fallbacks | 14px / 1.6 baseline | minimum 44px touch targets |
| Code | IBM Plex Mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace | .82em / 1.5 | locally scrollable when needed |

Font names are fallback lists, not a claim every font is bundled or installed. Preserve the existing local font delivery and preload contract. Paragraphs align to the reading start; mobile CJK must not stretch mixed Latin words through justification. Titles and summaries wrap without line clamps. Dates remain below titles.

## Responsive layout

| Available viewport | Reading layout |
| --- | --- |
| 320–620px | Natural header row, direct language action and search; footer navigation in 3 + 4 items. Gutters `clamp(18px,5.5vw,30px)`. Theme control in the footer. |
| 621–1023px | Quiet top header; reading column capped at 672px. |
| 1024px and wider | 672px reading column with the 224px signature/navigation rail on the right. |
| 1280px and wider | Article outline or timeline years may use the left rail. |

These are default-size targets, not fixed viewport canvases. At 200% text enlargement the available reading width takes priority. The header and timeline rows wrap naturally instead of squeezing titles into a one-character column. Short desktop windows allow compact rail navigation while retaining visible focus and access to every action. Code and tables may scroll within their own containers; the whole page must not scroll horizontally.

## Component contracts

- `PostList`: equal title sizes; one date; author summary when nonblank, otherwise a cleaned excerpt. No sample counts, fixed language lists, trial chapters, or artificial “read full article” truncation.
- Post body: all real content, public heading IDs, footnotes, code-copy, figures, metadata, and existing detail-page functions remain. The first content blocks retain their existing entry rhythm.
- `TOC`: native nested outline links and an accessible disclosure. `toc:false` wins. No headings means no empty mobile dock. Direct hash URLs keep priority over saved list positions.
- `ArticleFind`: local visible-article search, separate from global search. Results grouped by actual sections, initially expanded for a new query; duplicate sentences are coalesced. Clicking a result reaches its exact text; reopening retains the chosen sentence and same-query groups. IME composition, Escape, focus, and route cleanup are part of the contract.
- Global search: keep the existing entry and Cmd/Ctrl+K, configured Cloudflare AI Search, and Pagefind fallback. Ask AI remains disabled. Script-dependent buttons appear only after initialization; reserve their invisible, non-focusable geometry in scripting-enabled browsers to avoid pushing the article down. No-JS reading and native links still work, with those buttons removed from layout.
- Timeline: continuous chronological entries and year jumps, with aligned dates and wrapping titles. Year controls reflect real data. Native year links remain usable without JavaScript.
- Reading return: same-tab, same-language actual source only; no invented pagination or history entries. Respect reader scroll/keyboard input and browser Back/Forward. The signature is an explicit return to the top-level home.
- Sound: retain the original ten WAV files, original desktop trigger gate, user gesture, mute/volume choices, and reduced-motion behavior. Do not add sounds to navigation or article entry.

## Verification and prohibited patterns

Compare identical content, language, theme, and viewport before/after. Check zh/en/ja in both modes at 320/375/414/768/1024/1440+, the 620/621, 1023/1024, and 1279/1280 boundaries, 200% text, landscape, reduced motion, forced colors, slow fonts, no JavaScript, anchors, browser history, and full-length content. Distinguish automation from physical-device, soft-keyboard, and safe-area testing.

Keep the 0.4.2 per-page UnoCSS gate and standalone HTML isolation. Migrate obsolete class-name sentinels to equivalent computed-style assertions; do not remove behavior assertions to obtain green tests. The consumer must retain overrides, dependency checks, and post-build processing.

Do not introduce a hero card, unequal list title sizes, yellow search marks, margin-note decorations, hidden overflow to conceal layout defects, sample chapter counts, forced audio, new Ask AI UI, theme/package renaming, or new share-card designs in this change. Publishing and renaming remain deferred.
