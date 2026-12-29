import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import test from 'node:test'
import { parse } from 'yaml'
import { ThemeConfigSchema } from '../src/config-schema.ts'
import { themeConfig } from '../src/config.ts'

const ROOT = resolve(import.meta.dirname, '..')
const SCAN_DIRS = ['src/components', 'src/pages', 'src/styles']
const SCAN_EXTENSIONS = new Set(['.astro', '.css', '.ts', '.tsx', '.mjs'])
const FOREGROUND_ALPHA_RE = /(?<![a-zA-Z0-9-])(?:c|text)-(secondary|primary)\/(\d+(?:\.\d+)?)(?![\w-])/g
const BORDER_ALPHA_UTILITY_RE = /(?<![a-zA-Z0-9-])border-(?:[trblxy]-)?(secondary|primary)\/(\d+(?:\.\d+)?)(?![\w-])/g
const BORDER_OKLCH_ALPHA_RE = /oklch\(\s*var\(--un-preset-theme-colors-(secondary|primary)\)\s*\/\s*([\d.]+%?)\s*\)/g
const BORDER_COLOR_MIX_ALPHA_RE = /color-mix\(\s*in\s+oklch\s*,\s*var\(--(ask-fg|ask-fg-secondary|un-preset-theme-colors-(?:primary|secondary))\)\s+([\d.]+)%\s*,\s*transparent\s*\)/g

type Srgb = [number, number, number]

interface ModePalette {
  primary: Srgb
  secondary: Srgb
  muted: Srgb
  background: Srgb
  preSurface: Srgb
}

interface Palette {
  light: ModePalette
  dark: ModePalette
}

interface SourceFile {
  path: string
  content: string
}

interface ForegroundExemption {
  path: string
  utility: string
  matchesContext: (lines: string[], lineIndex: number) => boolean
}

interface ForegroundViolation {
  path: string
  line: number
  utility: string
  lightRatio: number
  darkRatio: number
}

interface BorderViolation {
  path: string
  selector: string
  tokenExpression: string
  lightRatio: number
  darkRatio: number
}

function parseOklch(value: string): { l: number, c: number, h: number, alpha: number } {
  const match = value.trim().match(/^oklch\(\s*([\d.]+%?)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+%?))?\s*\)$/)
  assert.ok(match, `Expected oklch() token, got: ${value}`)
  const l = match[1].endsWith('%') ? Number.parseFloat(match[1]) / 100 : Number.parseFloat(match[1])
  const c = Number.parseFloat(match[2])
  const h = Number.parseFloat(match[3])
  const alpha = match[4]
    ? (match[4].endsWith('%') ? Number.parseFloat(match[4]) / 100 : Number.parseFloat(match[4]))
    : 1
  return { l, c, h, alpha }
}

function mixOklch(
  c1: { l: number, c: number, h: number },
  weight1: number,
  c2: { l: number, c: number, h: number },
): Srgb {
  const weight2 = 1 - weight1
  const l = c1.l * weight1 + c2.l * weight2
  const c = c1.c * weight1 + c2.c * weight2
  let h = c1.h
  if (c1.c === 0 && c2.c > 0) {
    h = c2.h
  }
  else if (c1.c > 0 && c2.c > 0 && c1.h !== c2.h) {
    let diff = c2.h - c1.h
    if (diff > 180) {
      diff -= 360
    }
    else if (diff < -180) {
      diff += 360
    }
    h = (c1.h + diff * weight2 + 360) % 360
  }
  return oklchToSrgb(l, c, h)
}

function resolveAskSurfaceFromCss(
  askAiCss: string,
  selector: string,
  modeColors: { primary: string, background: string },
): Srgb {
  const block = extractCssRuleBlock(askAiCss, selector)
  const declMatch = block.match(/--ask-surface:\s*color-mix\(([^;]+)\)\s*;/)
  assert.ok(declMatch, `Could not locate --ask-surface color-mix() in ${selector} of src/styles/ask-ai.css`)

  const parts = declMatch[1].split(',').map(part => part.trim())
  assert.equal(parts.length, 3, `Expected 3 arguments in --ask-surface color-mix(), got: ${declMatch[1]}`)
  assert.equal(parts[0], 'in oklch', `Expected 'in oklch' in --ask-surface color-mix(), got: ${parts[0]}`)

  const leftMatch = parts[1].match(/^(\S(?:.*\S)?)\s+([\d.]+)%$/)
  assert.ok(leftMatch, `Could not parse weighted color in --ask-surface: ${parts[1]}`)

  const primary = parseOklch(modeColors.primary)
  const background = parseOklch(modeColors.background)
  const resolveOperand = (expr: string): { l: number, c: number, h: number } => {
    const trimmed = expr.trim()
    if (trimmed === 'var(--ask-bg)') {
      return background
    }
    if (trimmed === 'var(--ask-fg)') {
      return primary
    }
    if (trimmed === 'white') {
      return { l: 1, c: 0, h: background.h }
    }
    if (trimmed === 'black') {
      return { l: 0, c: 0, h: background.h }
    }
    return parseOklch(trimmed)
  }

  const left = resolveOperand(leftMatch[1])
  const weight = Number.parseFloat(leftMatch[2]) / 100
  const right = resolveOperand(parts[2])
  return mixOklch(left, weight, right)
}

function oklchToSrgb(lVal: number, cVal: number, hDeg: number): Srgb {
  const h = (hDeg * Math.PI) / 180
  const a = cVal * Math.cos(h)
  const b = cVal * Math.sin(h)

  const l_ = lVal + 0.3963377774 * a + 0.2158037573 * b
  const m_ = lVal - 0.1055613458 * a - 0.0638541728 * b
  const s_ = lVal - 0.0894841775 * a - 1.2914855480 * b

  const l = l_ ** 3
  const m = m_ ** 3
  const s = s_ ** 3

  const clamp = (v: number) => Math.min(1, Math.max(0, v))
  const gamma = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * (c ** (1 / 2.4)) - 0.055)

  return [
    gamma(clamp(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s)),
    gamma(clamp(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s)),
    gamma(clamp(-0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s)),
  ]
}

function alphaBlend(fg: Srgb, bg: Srgb, alpha: number): Srgb {
  return [
    fg[0] * alpha + bg[0] * (1 - alpha),
    fg[1] * alpha + bg[1] * (1 - alpha),
    fg[2] * alpha + bg[2] * (1 - alpha),
  ]
}

function hexToSrgb(hex: string): Srgb {
  const clean = hex.replace('#', '')
  return [
    Number.parseInt(clean.slice(0, 2), 16) / 255,
    Number.parseInt(clean.slice(2, 4), 16) / 255,
    Number.parseInt(clean.slice(4, 6), 16) / 255,
  ]
}

function relativeLuminance([r, g, b]: Srgb): number {
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

function contrastRatio(c1: Srgb, c2: Srgb): number {
  const l1 = relativeLuminance(c1)
  const l2 = relativeLuminance(c2)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

function extractColorBlock(source: string, anchor: string): Record<string, string> {
  const start = source.indexOf(anchor)
  assert.notEqual(start, -1, `Could not locate ${anchor} in uno.config.ts`)
  const closeBrace = source.indexOf('}', start)
  const block = source.slice(start, closeBrace)
  const entries: Record<string, string> = {}
  for (const match of block.matchAll(/(\w+):\s*'([^']+)'/g)) {
    entries[match[1]] = match[2]
  }
  return entries
}

function loadDefaultPalette(): { raw: Record<string, any>, palette: Palette } {
  const raw = parse(readFileSync(resolve(ROOT, 'default-config.yaml'), 'utf8'))
  const toMode = (mode: Record<string, string>): ModePalette => {
    const primaryParsed = parseOklch(mode.primary)
    const secondaryParsed = parseOklch(mode.secondary)
    const mutedParsed = parseOklch(mode.muted)
    const backgroundParsed = parseOklch(mode.background)

    const primary = oklchToSrgb(primaryParsed.l, primaryParsed.c, primaryParsed.h)
    const secondary = oklchToSrgb(secondaryParsed.l, secondaryParsed.c, secondaryParsed.h)
    const muted = oklchToSrgb(mutedParsed.l, mutedParsed.c, mutedParsed.h)
    const background = oklchToSrgb(backgroundParsed.l, backgroundParsed.c, backgroundParsed.h)

    return {
      primary,
      secondary,
      muted,
      background,
      // Code blocks render over bg-secondary/5
      preSurface: alphaBlend(secondary, background, 0.05),
    }
  }

  return {
    raw,
    palette: {
      light: toMode(raw.color.light),
      dark: toMode(raw.color.dark),
    },
  }
}

function collectSourceFiles(dirs: string[]): SourceFile[] {
  const files: SourceFile[] = []
  const walk = (dirPath: string) => {
    for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
      const fullPath = resolve(dirPath, entry.name)
      if (entry.isDirectory()) {
        walk(fullPath)
      }
      else if (entry.isFile()) {
        const ext = entry.name.slice(entry.name.lastIndexOf('.'))
        if (SCAN_EXTENSIONS.has(ext)) {
          files.push({
            path: relative(ROOT, fullPath).replaceAll('\\', '/'),
            content: readFileSync(fullPath, 'utf8'),
          })
        }
      }
    }
  }

  for (const dir of dirs) {
    walk(resolve(ROOT, dir))
  }
  return files
}

function findLowContrastForegroundUtilities(
  files: SourceFile[],
  palette: Palette,
  exemptions: ForegroundExemption[] = [],
): ForegroundViolation[] {
  const violations: ForegroundViolation[] = []

  for (const file of files) {
    const lines = file.content.split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      for (const match of line.matchAll(FOREGROUND_ALPHA_RE)) {
        const utility = match[0]
        const token = match[1] as 'primary' | 'secondary'
        const alpha = Number.parseFloat(match[2]) / 100

        const lightFg = alphaBlend(palette.light[token], palette.light.background, alpha)
        const darkFg = alphaBlend(palette.dark[token], palette.dark.background, alpha)
        const lightRatio = contrastRatio(lightFg, palette.light.background)
        const darkRatio = contrastRatio(darkFg, palette.dark.background)

        if (lightRatio >= 4.5 && darkRatio >= 4.5) {
          continue
        }

        const isExempt = exemptions.some(
          ex => ex.path === file.path && ex.utility === utility && ex.matchesContext(lines, i),
        )
        if (!isExempt) {
          violations.push({
            path: file.path,
            line: i + 1,
            utility,
            lightRatio,
            darkRatio,
          })
        }
      }
    }
  }

  return violations
}

function extractCssRuleBlock(source: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, 's')
  const match = source.match(re)
  assert.ok(match, `Could not locate CSS rule block for selector: ${selector}`)
  return match[1]
}

function findLowContrastInputBorderUtilities(
  blocks: Array<{ path: string, selector: string, body: string }>,
  palette: Palette,
): BorderViolation[] {
  const violations: BorderViolation[] = []

  const checkAlpha = (
    path: string,
    selector: string,
    tokenExpression: string,
    token: 'primary' | 'secondary',
    alpha: number,
  ) => {
    const lightBorder = alphaBlend(palette.light[token], palette.light.background, alpha)
    const darkBorder = alphaBlend(palette.dark[token], palette.dark.background, alpha)
    const lightRatio = contrastRatio(lightBorder, palette.light.background)
    const darkRatio = contrastRatio(darkBorder, palette.dark.background)

    if (lightRatio < 3 || darkRatio < 3) {
      violations.push({
        path,
        selector,
        tokenExpression,
        lightRatio,
        darkRatio,
      })
    }
  }

  for (const block of blocks) {
    for (const match of block.body.matchAll(BORDER_ALPHA_UTILITY_RE)) {
      const token = match[1] as 'primary' | 'secondary'
      const alpha = Number.parseFloat(match[2]) / 100
      checkAlpha(block.path, block.selector, match[0], token, alpha)
    }

    for (const match of block.body.matchAll(BORDER_OKLCH_ALPHA_RE)) {
      const token = match[1] as 'primary' | 'secondary'
      const rawAlpha = match[2]
      const alpha = rawAlpha.endsWith('%') ? Number.parseFloat(rawAlpha) / 100 : Number.parseFloat(rawAlpha)
      checkAlpha(block.path, block.selector, match[0], token, alpha)
    }

    for (const match of block.body.matchAll(BORDER_COLOR_MIX_ALPHA_RE)) {
      const rawVar = match[1]
      const token: 'primary' | 'secondary' = rawVar === 'ask-fg-secondary' || rawVar === 'un-preset-theme-colors-secondary'
        ? 'secondary'
        : 'primary'
      const alpha = Number.parseFloat(match[2]) / 100
      checkAlpha(block.path, block.selector, match[0], token, alpha)
    }
  }

  return violations
}

// Explicit WCAG 2.2 SC 1.4.3 exemptions for purely decorative dividers and
// non-text SVG icons (which are governed by SC 1.4.11 >= 3:1 or pure decoration).
const DECORATIVE_AND_ICON_EXEMPTIONS: ForegroundExemption[] = [
  {
    path: 'src/components/Footer.astro',
    utility: 'c-secondary/45',
    matchesContext: (lines, idx) => lines[idx].includes('aria-hidden="true"'),
  },
  {
    path: 'src/styles/markdown.css',
    utility: 'c-secondary/25',
    matchesContext: (lines, idx) => lines[idx - 1]?.includes(':where(hr)::before') ?? false,
  },
  {
    path: 'src/components/Widgets/TOC.astro',
    utility: 'c-secondary/70',
    matchesContext: (lines, idx) =>
      lines.slice(Math.max(0, idx - 5), idx + 1).join('\n').includes('id="toc-chevron"')
      && lines.slice(Math.max(0, idx - 5), idx + 1).join('\n').includes('aria-hidden="true"'),
  },
  {
    path: 'src/components/Widgets/BackButton.astro',
    utility: 'c-secondary/60',
    matchesContext: (lines, idx) =>
      lines.slice(Math.max(0, idx - 3), idx + 6).join('\n').includes('id="back-button"')
      && lines.slice(Math.max(0, idx - 3), idx + 8).join('\n').includes('<GoBackIcon'),
  },
]

test('muted color tokens in config defaults and uno.config.ts meet WCAG AA 4.5:1 on background and tinted pre surfaces', () => {
  const { raw: defaultConfig, palette } = loadDefaultPalette()
  const unoSource = readFileSync(resolve(ROOT, 'uno.config.ts'), 'utf8')

  // default-config.yaml, src/config.ts, and ThemeConfigSchema defaults stay in sync.
  assert.ok(defaultConfig.color.light.muted, 'Missing color.light.muted in default-config.yaml')
  assert.ok(defaultConfig.color.dark.muted, 'Missing color.dark.muted in default-config.yaml')
  assert.equal(themeConfig.color.light.muted, defaultConfig.color.light.muted)
  assert.equal(themeConfig.color.dark.muted, defaultConfig.color.dark.muted)

  const withoutMuted = structuredClone(defaultConfig)
  delete withoutMuted.color.light.muted
  delete withoutMuted.color.dark.muted
  const parsedDefaults = ThemeConfigSchema.parse(withoutMuted)
  assert.equal(parsedDefaults.color.light.muted, defaultConfig.color.light.muted)
  assert.equal(parsedDefaults.color.dark.muted, defaultConfig.color.dark.muted)

  // uno.config.ts consumes ...light / ...dark without hardcoding muted overrides.
  const darkTokens = extractColorBlock(unoSource, '...dark,')
  const lightTokens = extractColorBlock(unoSource, '...light,')
  assert.equal(lightTokens.muted, undefined, 'uno.config.ts must consume light.muted via ...light instead of hardcoding it')
  assert.equal(darkTokens.muted, undefined, 'uno.config.ts must consume dark.muted via ...dark instead of hardcoding it')

  const lightMuted = parseOklch(defaultConfig.color.light.muted)
  const darkMuted = parseOklch(defaultConfig.color.dark.muted)
  assert.equal(lightMuted.alpha, 1, 'Light muted token must be full opacity')
  assert.equal(darkMuted.alpha, 1, 'Dark muted token must be full opacity')

  const lightBgRatio = contrastRatio(palette.light.muted, palette.light.background)
  const darkBgRatio = contrastRatio(palette.dark.muted, palette.dark.background)
  assert.ok(lightBgRatio >= 4.5, `Light muted on background ${lightBgRatio.toFixed(2)}:1 is below 4.5:1`)
  assert.ok(darkBgRatio >= 4.5, `Dark muted on background ${darkBgRatio.toFixed(2)}:1 is below 4.5:1`)

  const lightPreRatio = contrastRatio(palette.light.muted, palette.light.preSurface)
  const darkPreRatio = contrastRatio(palette.dark.muted, palette.dark.preSurface)
  assert.ok(lightPreRatio >= 4.5, `Light muted on bg-secondary/5 pre surface ${lightPreRatio.toFixed(2)}:1 is below 4.5:1`)
  assert.ok(darkPreRatio >= 4.5, `Dark muted on bg-secondary/5 pre surface ${darkPreRatio.toFixed(2)}:1 is below 4.5:1`)
})

test('admonition tokens in uno.config.ts are full-opacity and meet WCAG AA 4.5:1', () => {
  const { palette } = loadDefaultPalette()
  const unoSource = readFileSync(resolve(ROOT, 'uno.config.ts'), 'utf8')

  const darkTokens = extractColorBlock(unoSource, '...dark,')
  const lightTokens = extractColorBlock(unoSource, '...light,')
  const requiredTokens = ['note', 'tip', 'important', 'warning', 'caution']

  for (const name of requiredTokens) {
    assert.ok(lightTokens[name], `Missing light token: ${name}`)
    assert.ok(darkTokens[name], `Missing dark token: ${name}`)

    const lightColor = parseOklch(lightTokens[name])
    assert.equal(lightColor.alpha, 1, `Light ${name} token must be full opacity`)
    const lightRatio = contrastRatio(oklchToSrgb(lightColor.l, lightColor.c, lightColor.h), palette.light.background)
    assert.ok(lightRatio >= 4.5, `Light ${name} contrast ${lightRatio.toFixed(2)}:1 is below 4.5:1`)

    const darkColor = parseOklch(darkTokens[name])
    assert.equal(darkColor.alpha, 1, `Dark ${name} token must be full opacity`)
    const darkRatio = contrastRatio(oklchToSrgb(darkColor.l, darkColor.c, darkColor.h), palette.dark.background)
    assert.ok(darkRatio >= 4.5, `Dark ${name} contrast ${darkRatio.toFixed(2)}:1 is below 4.5:1`)
  }
})

test('components, pages, and styles do not use sub-4.5:1 foreground alpha modifiers on text', () => {
  const { palette } = loadDefaultPalette()
  const files = collectSourceFiles(SCAN_DIRS)
  assert.ok(files.length > 0, 'Expected source files to scan')

  const violations = findLowContrastForegroundUtilities(files, palette, DECORATIVE_AND_ICON_EXEMPTIONS)
  assert.deepEqual(
    violations,
    [],
    `Found sub-4.5:1 foreground alpha utilities:\n${violations
      .map(v => `  ${v.path}:${v.line} ${v.utility} (light ${v.lightRatio.toFixed(2)}:1, dark ${v.darkRatio.toFixed(2)}:1)`)
      .join('\n')}`,
  )
})

test('foreground alpha regression guard flags c-secondary/70 and c-secondary/40 fixtures', () => {
  const { palette } = loadDefaultPalette()
  const fixtures: SourceFile[] = [
    {
      path: 'src/components/FixtureList.astro',
      content: [
        '<div class="mt-1 text-3.3 c-secondary/70 font-time">2026-04-01</div>',
        '<p class="c-secondary/80 bg-secondary/5 border-secondary/25">Accessible secondary text</p>',
      ].join('\n'),
    },
    {
      path: 'src/styles/fixture.css',
      content: '.fixture code span.line::before { --at-apply: \'absolute left-0 c-secondary/40\'; }',
    },
  ]

  const violations = findLowContrastForegroundUtilities(fixtures, palette)
  assert.equal(violations.length, 2)
  assert.equal(violations[0].utility, 'c-secondary/70')
  assert.equal(violations[0].line, 1)
  assert.ok(violations[0].lightRatio < 4.5)
  assert.equal(violations[1].utility, 'c-secondary/40')
  assert.equal(violations[1].line, 1)
  assert.ok(violations[1].lightRatio < 4.5)
  assert.ok(violations[1].darkRatio < 4.5)
})

function extractMermaidThemeVariables(source: string, isDark: boolean): Record<string, string> {
  const marker = isDark ? 'darkMode: true,' : 'darkMode: false,'
  const start = source.indexOf(marker)
  assert.notEqual(start, -1, `Could not locate ${marker} in MediaEmbed.astro`)
  const end = source.indexOf('}', start)
  assert.notEqual(end, -1, `Could not locate closing brace for ${marker}`)
  const block = source.slice(start, end)
  const vars: Record<string, string> = {}
  for (const match of block.matchAll(/(\w+):\s*'(#[0-9a-f]{6})'/gi)) {
    vars[match[1]] = match[2]
  }
  return vars
}

function extractCssCustomProperties(css: string, selector: string): Record<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`${escaped}\\s*\\{([\\s\\S]*?)\\}`, 'g')
  const vars: Record<string, string> = {}
  for (const match of css.matchAll(re)) {
    for (const prop of match[1].matchAll(/(--mermaid-[a-z-]+):\s*(#[0-9a-f]{6})\s*;/gi)) {
      vars[prop[1]] = prop[2]
    }
  }
  return vars
}

function extractAtRuleBlock(css: string, headerPattern: RegExp): string | null {
  const match = headerPattern.exec(css)
  if (!match) {
    return null
  }
  const openIdx = css.indexOf('{', match.index)
  if (openIdx === -1) {
    return null
  }
  let depth = 0
  for (let i = openIdx; i < css.length; i++) {
    if (css[i] === '{') {
      depth++
    }
    else if (css[i] === '}') {
      depth--
      if (depth === 0) {
        return css.slice(openIdx + 1, i)
      }
    }
  }
  return null
}

test('Mermaid light and dark themeVariables in MediaEmbed.astro meet WCAG 2.2 SC 1.4.3 and SC 1.4.11', () => {
  const source = readFileSync(resolve(ROOT, 'src/components/Widgets/MediaEmbed.astro'), 'utf8')

  for (const [mode, isDark] of [['light', false], ['dark', true]] as const) {
    const vars = extractMermaidThemeVariables(source, isDark)
    const requiredKeys = [
      'background',
      'primaryColor',
      'primaryTextColor',
      'primaryBorderColor',
      'secondaryColor',
      'secondaryTextColor',
      'secondaryBorderColor',
      'tertiaryColor',
      'tertiaryTextColor',
      'lineColor',
      'textColor',
      'mainBkg',
      'nodeBorder',
      'clusterBkg',
      'clusterBorder',
      'edgeLabelBackground',
      'labelBackground',
    ]
    for (const key of requiredKeys) {
      assert.ok(vars[key], `Missing ${mode} Mermaid themeVariable: ${key}`)
    }

    const textPairs: Array<[string, string, string]> = [
      ['primaryTextColor on primaryColor', vars.primaryTextColor, vars.primaryColor],
      ['primaryTextColor on mainBkg', vars.primaryTextColor, vars.mainBkg],
      ['secondaryTextColor on secondaryColor', vars.secondaryTextColor, vars.secondaryColor],
      ['tertiaryTextColor on tertiaryColor', vars.tertiaryTextColor, vars.tertiaryColor],
      ['textColor on background', vars.textColor, vars.background],
      ['textColor on edgeLabelBackground', vars.textColor, vars.edgeLabelBackground],
      ['textColor on labelBackground', vars.textColor, vars.labelBackground],
      ['textColor on clusterBkg', vars.textColor, vars.clusterBkg],
    ]
    for (const [label, fg, bg] of textPairs) {
      const ratio = contrastRatio(hexToSrgb(fg), hexToSrgb(bg))
      assert.ok(
        ratio >= 4.5,
        `Mermaid ${mode} ${label} (${fg} on ${bg}) contrast ${ratio.toFixed(2)}:1 is below 4.5:1`,
      )
    }

    const borderPairs: Array<[string, string, string]> = [
      ['primaryBorderColor vs background', vars.primaryBorderColor, vars.background],
      ['primaryBorderColor vs primaryColor', vars.primaryBorderColor, vars.primaryColor],
      ['nodeBorder vs background', vars.nodeBorder, vars.background],
      ['nodeBorder vs mainBkg', vars.nodeBorder, vars.mainBkg],
      ['secondaryBorderColor vs background', vars.secondaryBorderColor, vars.background],
      ['secondaryBorderColor vs secondaryColor', vars.secondaryBorderColor, vars.secondaryColor],
      ['clusterBorder vs background', vars.clusterBorder, vars.background],
      ['clusterBorder vs clusterBkg', vars.clusterBorder, vars.clusterBkg],
      ['lineColor vs background', vars.lineColor, vars.background],
    ]
    for (const [label, border, surface] of borderPairs) {
      const ratio = contrastRatio(hexToSrgb(border), hexToSrgb(surface))
      assert.ok(
        ratio >= 3,
        `Mermaid ${mode} ${label} (${border} vs ${surface}) contrast ${ratio.toFixed(2)}:1 is below 3.0:1`,
      )
    }
  }
})

test('Mermaid semantic classes in extension.css meet WCAG 2.2 SC 1.4.3 and SC 1.4.11 in light and dark modes', () => {
  const css = readFileSync(resolve(ROOT, 'src/styles/extension.css'), 'utf8')
  const mediaEmbed = readFileSync(resolve(ROOT, 'src/components/Widgets/MediaEmbed.astro'), 'utf8')

  const lightVars = extractCssCustomProperties(css, ':root')
  const darkVars = extractCssCustomProperties(css, 'html.dark')
  const lightBg = extractMermaidThemeVariables(mediaEmbed, false).background
  const darkBg = extractMermaidThemeVariables(mediaEmbed, true).background

  const semanticClasses = [
    'accent-info',
    'accent-warn',
    'accent-success',
    'accent-danger',
    'accent-neutral',
    'cluster-info',
    'cluster-danger',
    'cluster-neutral',
  ]

  for (const [mode, vars, pageBg] of [
    ['light', lightVars, lightBg],
    ['dark', darkVars, darkBg],
  ] as const) {
    for (const cls of semanticClasses) {
      const fill = vars[`--mermaid-${cls}-fill`]
      const stroke = vars[`--mermaid-${cls}-stroke`]
      const text = vars[`--mermaid-${cls}-text`]
      assert.ok(fill, `Missing ${mode} --mermaid-${cls}-fill in src/styles/extension.css`)
      assert.ok(stroke, `Missing ${mode} --mermaid-${cls}-stroke in src/styles/extension.css`)
      assert.ok(text, `Missing ${mode} --mermaid-${cls}-text in src/styles/extension.css`)

      const textRatio = contrastRatio(hexToSrgb(text), hexToSrgb(fill))
      assert.ok(
        textRatio >= 4.5,
        `Mermaid ${mode} .${cls} text contrast (${text} on ${fill}) ${textRatio.toFixed(2)}:1 is below 4.5:1`,
      )

      const strokeFillRatio = contrastRatio(hexToSrgb(stroke), hexToSrgb(fill))
      assert.ok(
        strokeFillRatio >= 3,
        `Mermaid ${mode} .${cls} stroke vs fill (${stroke} vs ${fill}) ${strokeFillRatio.toFixed(2)}:1 is below 3.0:1`,
      )

      const strokeBgRatio = contrastRatio(hexToSrgb(stroke), hexToSrgb(pageBg))
      assert.ok(
        strokeBgRatio >= 3,
        `Mermaid ${mode} .${cls} stroke vs background (${stroke} vs ${pageBg}) ${strokeBgRatio.toFixed(2)}:1 is below 3.0:1`,
      )
    }
  }

  // Must support both current pre.mermaid and PR #80 .mermaid-diagram wrappers
  assert.match(css, /:is\(pre\.mermaid,\s*\.mermaid-diagram\)\s+svg/)
  for (const cls of semanticClasses) {
    assert.ok(css.includes(`.${cls}`), `Missing selector for .${cls} in src/styles/extension.css`)
  }

  // Must preserve @media (forced-colors: active) without !important traps on system colors
  assert.match(css, /@media\s*\(forced-colors:\s*none\)/)
  const forcedActiveBlock = extractAtRuleBlock(css, /@media\s*\(forced-colors:\s*active\)/)
  assert.ok(forcedActiveBlock, 'Missing @media (forced-colors: active) block in src/styles/extension.css')
  assert.doesNotMatch(forcedActiveBlock, /!important/, 'forced-colors: active rules must not use !important traps')
  assert.match(forcedActiveBlock, /\bCanvas\b/)
  assert.match(forcedActiveBlock, /\bCanvasText\b/)
})

test('shared --input-border token, uno-input-border shortcut, and form control borders meet WCAG 2.2 SC 1.4.11 (>= 3:1)', () => {
  const { raw: defaultConfig, palette } = loadDefaultPalette()
  const globalCss = readFileSync(resolve(ROOT, 'src/styles/global.css'), 'utf8')
  const unoSource = readFileSync(resolve(ROOT, 'uno.config.ts'), 'utf8')
  const searchAstro = readFileSync(resolve(ROOT, 'src/pages/[...lang]/search.astro'), 'utf8')
  const askAiCss = readFileSync(resolve(ROOT, 'src/styles/ask-ai.css'), 'utf8')
  const twikooCss = readFileSync(resolve(ROOT, 'src/styles/comment-twikoo.css'), 'utf8')
  const walineCss = readFileSync(resolve(ROOT, 'src/styles/comment-waline.css'), 'utf8')

  // 1. --input-border custom property maps to full-opacity muted token.
  assert.match(
    globalCss,
    /--input-border:\s*oklch\(var\(--un-preset-theme-colors-muted\)\)\s*;/,
    'src/styles/global.css must define --input-border: oklch(var(--un-preset-theme-colors-muted));',
  )

  const lightMutedRatio = contrastRatio(palette.light.muted, palette.light.background)
  const darkMutedRatio = contrastRatio(palette.dark.muted, palette.dark.background)
  assert.ok(lightMutedRatio >= 3, `Light --input-border contrast ${lightMutedRatio.toFixed(2)}:1 is below 3:1`)
  assert.ok(darkMutedRatio >= 3, `Dark --input-border contrast ${darkMutedRatio.toFixed(2)}:1 is below 3:1`)

  // Verify --input-border against both --ask-bg and the tinted --ask-surface in light and dark modes.
  const lightAskSurface = resolveAskSurfaceFromCss(askAiCss, '.ask-ai-root', defaultConfig.color.light)
  const darkAskSurface = resolveAskSurfaceFromCss(askAiCss, 'html.dark .ask-ai-root', defaultConfig.color.dark)
  const lightAskSurfaceRatio = contrastRatio(palette.light.muted, lightAskSurface)
  const darkAskSurfaceRatio = contrastRatio(palette.dark.muted, darkAskSurface)
  assert.ok(lightAskSurfaceRatio >= 3, `Light --input-border vs --ask-surface contrast ${lightAskSurfaceRatio.toFixed(2)}:1 is below 3:1`)
  assert.ok(darkAskSurfaceRatio >= 3, `Dark --input-border vs --ask-surface contrast ${darkAskSurfaceRatio.toFixed(2)}:1 is below 3:1`)

  // 2. uno-input-border shortcut uses solid border with full-opacity muted token.
  const shortcutMatch = unoSource.match(/'uno-input-border':\s*'([^']+)'/)
  assert.ok(shortcutMatch, 'Missing uno-input-border shortcut in uno.config.ts')
  const shortcutTokens = new Set(shortcutMatch[1].split(/\s+/))
  assert.ok(shortcutTokens.has('border'), 'uno-input-border must include border')
  assert.ok(shortcutTokens.has('border-solid'), 'uno-input-border must include border-solid')
  assert.ok(shortcutTokens.has('border-muted'), 'uno-input-border must include border-muted')

  // 3. Search page and Ask AI input consume --input-border.
  const searchBlock = extractCssRuleBlock(searchAstro, '.search-container .pagefind-ui')
  assert.match(
    searchBlock,
    /--pagefind-ui-border:\s*var\(--input-border\)\s*;/,
    'search.astro must set --pagefind-ui-border to var(--input-border)',
  )

  const askAiInputBlock = extractCssRuleBlock(askAiCss, '.ask-ai-input')
  assert.match(
    askAiInputBlock,
    /border(?:-color)?:[^;]*var\(--input-border\)\s*;/,
    'src/styles/ask-ai.css (.ask-ai-input) must consume var(--input-border)',
  )

  // 4. Twikoo and Waline form controls consume uno-input-border or border-muted.
  const cssVarFormControlBlocks = [
    { path: 'src/pages/[...lang]/search.astro', selector: '.search-container .pagefind-ui', body: searchBlock },
    { path: 'src/styles/ask-ai.css', selector: '.ask-ai-input', body: askAiInputBlock },
  ]
  const unoFormControlBlocks = [
    { path: 'src/styles/comment-twikoo.css', selector: '#twikoo .tk-meta-input', body: extractCssRuleBlock(twikooCss, '#twikoo .tk-meta-input') },
    { path: 'src/styles/comment-twikoo.css', selector: '#twikoo .el-textarea__inner', body: extractCssRuleBlock(twikooCss, '#twikoo .el-textarea__inner') },
    { path: 'src/styles/comment-twikoo.css', selector: '#twikoo .tk-cancel,\n#twikoo .tk-preview', body: extractCssRuleBlock(twikooCss, '#twikoo .tk-cancel,\n#twikoo .tk-preview') },
    { path: 'src/styles/comment-waline.css', selector: '#waline .wl-panel', body: extractCssRuleBlock(walineCss, '#waline .wl-panel') },
    { path: 'src/styles/comment-waline.css', selector: '#waline .wl-header-item', body: extractCssRuleBlock(walineCss, '#waline .wl-header-item') },
    { path: 'src/styles/comment-waline.css', selector: '#waline .wl-gif-popup input', body: extractCssRuleBlock(walineCss, '#waline .wl-gif-popup input') },
  ]

  for (const block of unoFormControlBlocks) {
    assert.match(
      block.body,
      /\b(?:uno-input-border|border-muted)\b/,
      `${block.path} (${block.selector}) must use uno-input-border or border-muted`,
    )
  }

  // 5. No sub-3:1 alpha border utilities, oklch alpha, or color-mix() alpha expressions remain on form controls.
  const formControlBlocks = [...cssVarFormControlBlocks, ...unoFormControlBlocks]
  const violations = findLowContrastInputBorderUtilities(formControlBlocks, palette)
  assert.deepEqual(
    violations,
    [],
    `Found sub-3:1 input border utilities:\n${violations
      .map(v => `  ${v.path} (${v.selector}) ${v.tokenExpression} (light ${v.lightRatio.toFixed(2)}:1, dark ${v.darkRatio.toFixed(2)}:1)`)
      .join('\n')}`,
  )
})

test('input border contrast guard flags sub-3:1 border alpha regressions on form controls', () => {
  const { palette } = loadDefaultPalette()
  const fixtures = [
    {
      path: 'src/pages/[...lang]/search.astro',
      selector: '.search-container .pagefind-ui',
      body: '--pagefind-ui-border: oklch(var(--un-preset-theme-colors-secondary) / 0.25);',
    },
    {
      path: 'src/styles/comment-twikoo.css',
      selector: '#twikoo .tk-meta-input',
      body: '--at-apply: \'border border-secondary/25 rounded\';',
    },
    {
      path: 'src/styles/comment-waline.css',
      selector: '#waline .wl-header-item',
      body: '--at-apply: \'border-b border-primary/25 border-solid\';',
    },
    {
      path: 'src/styles/ask-ai.css',
      selector: '.ask-ai-input',
      body: 'border: 1px solid color-mix(in oklch, var(--ask-fg) 24%, transparent);',
    },
    {
      path: 'src/styles/comment-twikoo.css',
      selector: '#twikoo .tk-cancel',
      body: '--at-apply: \'uno-input-border hover:border-secondary active:border-primary\';',
    },
  ]

  const violations = findLowContrastInputBorderUtilities(fixtures, palette)
  assert.equal(violations.length, 4)
  assert.equal(violations[0].tokenExpression, 'oklch(var(--un-preset-theme-colors-secondary) / 0.25)')
  assert.ok(violations[0].lightRatio < 3 && violations[0].darkRatio < 3)
  assert.equal(violations[1].tokenExpression, 'border-secondary/25')
  assert.ok(violations[1].lightRatio < 3 && violations[1].darkRatio < 3)
  assert.equal(violations[2].tokenExpression, 'border-primary/25')
  assert.ok(violations[2].lightRatio < 3 && violations[2].darkRatio < 3)
  assert.equal(violations[3].tokenExpression, 'color-mix(in oklch, var(--ask-fg) 24%, transparent)')
  assert.ok(violations[3].lightRatio < 3 && violations[3].darkRatio < 3)
})
