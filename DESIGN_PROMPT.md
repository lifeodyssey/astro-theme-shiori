# Design prompt: continuous reading

Use the approved three-page reading system for astro-theme-shiori: home → complete article → return to the actual list position; a continuous chronological timeline is the alternate entry. Preserve the Life Odyssey handwritten desktop right rail. No margin-note cards or featured-title hierarchy.

Paper/ink/body/subtext/accent are respectively `#fcfcfa/#181918/#303130/#60615f/#b3281d` in light and `#191a1b/#f0f0ec/#d6d7d4/#aaaca9/#ff8879` in dark. Use pale-red text markers, quiet rules, 3px code corners, and content-led spacing. No yellow marker, AI-purple palette, glass cards, or SaaS hero.

Reading column 672px, right rail 224px, desktop top space 80px, paragraph gap 20px. Chinese/Japanese body 19px/1.92 (mobile17px/1.88); English21px/1.64 (mobile19px/1.62). Use local serif fallbacks: Chinese Literata/Noto Serif SC/Songti SC; Japanese Source Serif4/Noto Serif JP/Yu Mincho; English Iowan Old Style/Georgia. Signature uses Snell Roundhand with bundled Snell-Black fallback. Controls use system sans; code uses monospace.

At ≤620px use a natural top header, direct language/search actions and 3+4 footer navigation. At621–1023px use a top masthead and max672px reading measure. At1024+ preserve the right rail; at1280+ allow a left outline/year rail. At200% enlargement wrap controls and timeline rows naturally, keeping a readable title width. Touch targets44px; mobile dock52px plus safe-area inset, only when a usable TOC exists.

Every home title has equal scale and a summary. The full article preserves existing anchors, footnotes, code, charts and detail actions. Local sentence search groups real results by actual chapter, supports IME and keyboard, and restores its selected sentence; global article search remains separate. Timeline dates align in their own column, titles wrap, years come from actual content. Restore actual source page/year/item/offset/focus. Do not invent sample quantities or trial-only links.

Motion is restrained (140ms, cubic-bezier(.22,1,.36,1)); retain existing entry and theme-transition feedback, honor reduced motion, and do not add audio. Compare real zh/en/ja content in light/dark at320/375/414/768/1024/1440+, no-JS and200%. Package naming, OG cards, release and deployment are outside this design change. Detailed component and test contracts are in DESIGN.md.
