import type { Canvas, CanvasKit, FontMgr, Paragraph, Image as SkImage } from 'canvaskit-wasm/full'
import type SharpType from 'sharp'
import type { OGImageOptions, RGBColor } from './og-cache'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { isMainThread, parentPort, workerData } from 'node:worker_threads'

export const OG_IMAGE_WIDTH_PX = 1200
export const OG_IMAGE_HEIGHT_PX = 630
export const OG_CONTENT_CEILING_Y_PX = 472
export const OG_SAFE_ZONE_TOP_Y_PX = 504

// Backwards-compatible aliases
export const OG_IMAGE_WIDTH = OG_IMAGE_WIDTH_PX
export const OG_IMAGE_HEIGHT = OG_IMAGE_HEIGHT_PX
export const OG_CONTENT_CEILING_Y = OG_CONTENT_CEILING_Y_PX
export const OG_SAFE_ZONE_TOP_Y = OG_SAFE_ZONE_TOP_Y_PX

const REMOTE_FONT_FETCH_TIMEOUT_MS = 10_000

// Option A ("白纸红注 · 书脊同源") finalized palette tokens
const PAPER_BG: RGBColor = [251, 251, 249] // #fbfbf9
const FRAME_EDGE: RGBColor = [222, 223, 218] // #dedfda
const TITLE_INK: RGBColor = [48, 49, 48] // #303130
const BRAND_INK: RGBColor = [24, 25, 24] // #181918
const META_INK: RGBColor = [96, 97, 95] // #60615f
const VERMILION_ACCENT: RGBColor = [179, 40, 29] // #b3281d

// Pixel geometry matching approved opt-a-* artboards (padding: 64 68 166 72)
const CONTENT_TOP_Y_PX = 64
const CONTENT_BOTTOM_Y_PX = 464
const MAIN_LEFT_X_PX = 72
const MAIN_WIDTH_PX = 772
const MAIN_RIGHT_X_PX = MAIN_LEFT_X_PX + MAIN_WIDTH_PX
const TITLE_BOX_TOP_Y_PX = 104
const TITLE_BOX_HEIGHT_PX = 318
const TITLE_MAX_HEIGHT_PX = 230
const TITLE_BOTTOM_CLEARANCE_PX = 50
const FOOTER_TEXT_Y_PX = 438
const FOOTER_TAGS_GAP_PX = 28
const FOOTER_TAGS_MIN_WIDTH_PX = 120
const SPINE_DIVIDER_X_PX = 892
const SPINE_LEFT_X_PX = 928
const SPINE_WIDTH_PX = 204
const BRAND_MAX_HEIGHT_PX = 92
const SPINE_RULE_Y_PX = 434
const SPINE_BADGE_Y_PX = 444

const SERIF_FAMILIES = ['Literata', 'Noto Serif SC']
const MONO_FAMILIES = ['IBM Plex Mono', 'Noto Serif SC']

const EN_TITLE_STEPS_PX = [54, 48, 44, 41, 38, 36] as const
const CJK_TITLE_STEPS_PX = [52, 46, 42, 40, 36] as const
const WORD_JOINER = '\u2060'
const HYPHENATED_TOKEN_RE = /(?<=[a-z0-9])([-./+])(?=[a-z0-9])/gi
const CJK_CHAR_RE = /[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF]/
const SPACE_AFTER_FULLWIDTH_RE = /([、，。：；！？「『（《])\s+/g
const SPACE_BEFORE_FULLWIDTH_RE = /\s+([、，。：；！？」』）》])/g

const workerModuleUrl = (workerData as { moduleUrl?: string } | null | undefined)?.moduleUrl ?? import.meta.url
const moduleRequire = createRequire(workerModuleUrl)
const sharp = moduleRequire('sharp') as typeof SharpType
const { TextNode } = moduleRequire('node-html-parser') as typeof import('node-html-parser')

export function decodeHtmlEntities(input: string): string {
  if (!input.includes('&')) {
    return input
  }
  return new TextNode(input).text
}

/**
 * Protect hyphenated/dotted technical tokens (`cc-switch`, `GPT-5.2`) and
 * short CJK word segments (via `Intl.Segmenter`) with U+2060 WORD JOINER so
 * CanvasKit wraps headlines cleanly without splitting tokens or leaving
 * single-character CJK widows.
 */
export function protectOgTitleBreaks(title: string, lang = 'zh'): string {
  const normalized = title
    .replace(/\s+/g, ' ')
    .replace(SPACE_AFTER_FULLWIDTH_RE, '$1')
    .replace(SPACE_BEFORE_FULLWIDTH_RE, '$1')
    .trim()
  if (!normalized) {
    return ''
  }

  const tokenProtected = normalized.replace(
    HYPHENATED_TOKEN_RE,
    `${WORD_JOINER}$1${WORD_JOINER}`,
  )

  if (!CJK_CHAR_RE.test(tokenProtected) || typeof Intl?.Segmenter !== 'function') {
    return tokenProtected
  }

  const locale = lang === 'ja' ? 'ja' : 'zh-CN'
  const segmenter = new Intl.Segmenter(locale, { granularity: 'word' })
  const parts: string[] = []

  for (const { segment, isWordLike } of segmenter.segment(tokenProtected)) {
    if (isWordLike && CJK_CHAR_RE.test(segment)) {
      const chars = Array.from(segment)
      if (chars.length >= 2 && chars.length <= 4) {
        parts.push(chars.join(WORD_JOINER))
        continue
      }
    }
    parts.push(segment)
  }

  return parts.join('')
}

interface RasterBrandEntry {
  image: SkImage
  targetW: number
  targetH: number
}

interface Deletable {
  delete: () => void
}

type TrackFn = <T extends Deletable>(obj: T) => T

let canvasKitPromise: Promise<CanvasKit> | undefined
const fontMgrCache = new Map<string, Promise<FontMgr | null>>()
const decodedImageCache = new Map<string, Promise<SkImage | null>>()
const rasterBrandCache = new Map<string, Promise<RasterBrandEntry | null>>()

function getCanvasKit(): Promise<CanvasKit> {
  if (!canvasKitPromise) {
    canvasKitPromise = (async () => {
      const canvasKitUrl = pathToFileURL(moduleRequire.resolve('canvaskit-wasm/full')).href
      const { default: init } = await import(canvasKitUrl) as { default: (opts: { locateFile: (file: string) => string }) => Promise<CanvasKit> }
      return init({
        locateFile: (file: string) => moduleRequire.resolve(`canvaskit-wasm/bin/full/${file}`),
      })
    })()
  }
  return canvasKitPromise
}

function getFontManager(fonts: readonly string[]): Promise<FontMgr | null> {
  const key = JSON.stringify(fonts)
  let cached = fontMgrCache.get(key)
  if (!cached) {
    cached = (async () => {
      const ck = await getCanvasKit()
      const buffers = await Promise.all(
        fonts.map(async (fontPath): Promise<ArrayBuffer | undefined> => {
          if (/^https?:\/\//i.test(fontPath)) {
            const response = await fetch(fontPath, {
              signal: AbortSignal.timeout(REMOTE_FONT_FETCH_TIMEOUT_MS),
            })
            if (!response.ok) {
              return undefined
            }
            return response.arrayBuffer()
          }
          const data = await readFile(fontPath)
          return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer
        }),
      )
      const validBuffers = buffers.filter((b): b is ArrayBuffer => b !== undefined)
      if (validBuffers.length === 0) {
        return null
      }
      return ck.FontMgr.FromData(...validBuffers)
    })()
    fontMgrCache.set(key, cached)
  }
  return cached
}

function getDecodedImage(imagePath: string): Promise<SkImage | null> {
  let cached = decodedImageCache.get(imagePath)
  if (!cached) {
    cached = (async () => {
      const [ck, fileBuffer] = await Promise.all([
        getCanvasKit(),
        readFile(imagePath),
      ])
      const encoded = ck.MakeImageFromEncoded(fileBuffer)
      if (!encoded) {
        return null
      }
      const w = encoded.width()
      const h = encoded.height()
      const surface = ck.MakeSurface(w, h)
      if (!surface) {
        return encoded
      }
      try {
        surface.getCanvas().drawImage(encoded, 0, 0, null)
        return surface.makeImageSnapshot()
      }
      finally {
        surface.delete()
        encoded.delete()
      }
    })()
    decodedImageCache.set(imagePath, cached)
  }
  return cached
}

function getRasterizedBrand(
  imagePath: string,
  maxW: number,
  maxH: number,
): Promise<RasterBrandEntry | null> {
  const key = `${imagePath}|${maxW}|${maxH}`
  let cached = rasterBrandCache.get(key)
  if (!cached) {
    cached = (async () => {
      const [ck, decoded] = await Promise.all([
        getCanvasKit(),
        getDecodedImage(imagePath),
      ])
      if (!decoded) {
        return null
      }
      const srcW = decoded.width()
      const srcH = decoded.height()
      const scale = Math.min(maxW / srcW, maxH / srcH, 1)
      const targetW = Math.max(1, Math.round(srcW * scale))
      const targetH = Math.max(1, Math.round(srcH * scale))
      const surface = ck.MakeSurface(targetW, targetH)
      if (!surface) {
        return { image: decoded, targetW, targetH }
      }
      const paint = new ck.Paint()
      const filter = ck.ImageFilter.MakeMatrixTransform(
        ck.Matrix.scaled(targetW / srcW, targetH / srcH),
        { filter: ck.FilterMode.Linear },
        null,
      )
      try {
        paint.setImageFilter(filter)
        surface.getCanvas().drawImage(decoded, 0, 0, paint)
        return {
          image: surface.makeImageSnapshot(),
          targetW,
          targetH,
        }
      }
      finally {
        filter.delete()
        paint.delete()
        surface.delete()
      }
    })()
    rasterBrandCache.set(key, cached)
  }
  return cached
}

function fillRect(
  ck: CanvasKit,
  canvas: Canvas,
  track: TrackFn,
  x: number,
  y: number,
  w: number,
  h: number,
  color: RGBColor,
): void {
  const paint = track(new ck.Paint())
  paint.setStyle(ck.PaintStyle.Fill)
  paint.setColor(ck.Color(...color))
  canvas.drawRect(ck.XYWHRect(x, y, w, h), paint)
}

function drawCanvasFrame(
  ck: CanvasKit,
  canvas: Canvas,
  track: TrackFn,
  bgColor: RGBColor,
): void {
  canvas.clear(ck.Color(...bgColor))
  const edgePaint = track(new ck.Paint())
  edgePaint.setStyle(ck.PaintStyle.Stroke)
  edgePaint.setStrokeWidth(1)
  edgePaint.setColor(ck.Color(...FRAME_EDGE))
  canvas.drawRect(ck.XYWHRect(0.5, 0.5, OG_IMAGE_WIDTH_PX - 1, OG_IMAGE_HEIGHT_PX - 1), edgePaint)
  fillRect(ck, canvas, track, SPINE_DIVIDER_X_PX, CONTENT_TOP_Y_PX, 1, CONTENT_BOTTOM_Y_PX - CONTENT_TOP_Y_PX, FRAME_EDGE)
}

function drawTopMeta(
  ck: CanvasKit,
  canvas: Canvas,
  fontMgr: FontMgr,
  track: TrackFn,
  category: string,
  date: string,
  accentColor: RGBColor,
): void {
  fillRect(ck, canvas, track, MAIN_LEFT_X_PX, CONTENT_TOP_Y_PX + 11, 34, 3, accentColor)
  if (!category && !date) {
    return
  }

  const pStyle = new ck.ParagraphStyle({
    maxLines: 1,
    ellipsis: '…',
    textAlign: ck.TextAlign.Left,
    textStyle: {
      color: ck.Color(...META_INK),
      fontFamilies: SERIF_FAMILIES,
      fontSize: 20,
      fontStyle: { weight: ck.FontWeight.Normal },
      heightMultiplier: 1.3,
    },
  })
  const builder = track(ck.ParagraphBuilder.Make(pStyle, fontMgr))
  if (category) {
    builder.addText(category)
  }
  if (category && date) {
    builder.pushStyle(new ck.TextStyle({
      color: ck.Color(...accentColor),
      fontFamilies: SERIF_FAMILIES,
      fontSize: 20,
      fontStyle: { weight: ck.FontWeight.Bold },
      heightMultiplier: 1.3,
    }))
    builder.addText('  ·  ')
    builder.pop()
  }
  if (date) {
    builder.pushStyle(new ck.TextStyle({
      color: ck.Color(...META_INK),
      fontFamilies: MONO_FAMILIES,
      fontSize: 19,
      fontStyle: { weight: ck.FontWeight.Medium },
      heightMultiplier: 1.3,
    }))
    builder.addText(date)
    builder.pop()
  }

  const paragraph = track(builder.build())
  paragraph.layout(MAIN_WIDTH_PX - 48)
  canvas.drawParagraph(paragraph, MAIN_LEFT_X_PX + 48, CONTENT_TOP_Y_PX - 1)
}

function buildTitleParagraph(
  ck: CanvasKit,
  fontMgr: FontMgr,
  text: string,
  fontSize: number,
  lineHeight: number,
  isEnglish: boolean,
  maxLines?: number,
): Paragraph {
  const pStyle = new ck.ParagraphStyle({
    textAlign: ck.TextAlign.Left,
    ...(maxLines ? { maxLines, ellipsis: '…' } : {}),
    textStyle: {
      color: ck.Color(...TITLE_INK),
      fontFamilies: SERIF_FAMILIES,
      fontSize,
      // Use Medium (500) on variable Literata in mixed CJK titles so Latin ink
      // density harmonizes with NotoSerifSC-SemiBold hairlines.
      fontStyle: { weight: isEnglish ? ck.FontWeight.SemiBold : ck.FontWeight.Medium },
      heightMultiplier: lineHeight,
      letterSpacing: isEnglish ? -0.4 : 0.3,
    },
  })
  const builder = ck.ParagraphBuilder.Make(pStyle, fontMgr)
  try {
    builder.addText(text)
    const paragraph = builder.build()
    paragraph.layout(MAIN_WIDTH_PX)
    return paragraph
  }
  finally {
    builder.delete()
  }
}

function layoutSteppedTitle(
  ck: CanvasKit,
  fontMgr: FontMgr,
  track: TrackFn,
  rawTitle: string,
  lang: string,
): Paragraph {
  const isEnglish = lang === 'en'
  const text = protectOgTitleBreaks(decodeHtmlEntities(rawTitle), lang)
  const steps = isEnglish ? EN_TITLE_STEPS_PX : CJK_TITLE_STEPS_PX

  for (const fontSize of steps) {
    const lineHeight = isEnglish
      ? (fontSize >= 48 ? 1.2 : 1.24)
      : (fontSize >= 48 ? 1.32 : 1.38)
    const candidate = buildTitleParagraph(ck, fontMgr, text, fontSize, lineHeight, isEnglish)
    if (candidate.getHeight() <= TITLE_MAX_HEIGHT_PX) {
      return track(candidate)
    }
    candidate.delete()
  }

  const fallbackLineHeight = isEnglish ? 1.24 : 1.36
  return track(buildTitleParagraph(ck, fontMgr, text, 36, fallbackLineHeight, isEnglish, 5))
}

function drawBottomMeta(
  ck: CanvasKit,
  canvas: Canvas,
  fontMgr: FontMgr,
  track: TrackFn,
  author: string,
  domain: string,
  tags: string,
  accentColor: RGBColor,
): void {
  const leftStyle = new ck.ParagraphStyle({
    maxLines: 1,
    ellipsis: '…',
    textAlign: ck.TextAlign.Left,
    textStyle: {
      color: ck.Color(...META_INK),
      fontFamilies: SERIF_FAMILIES,
      fontSize: 18,
      fontStyle: { weight: ck.FontWeight.Normal },
      heightMultiplier: 1.25,
    },
  })
  const leftBuilder = track(ck.ParagraphBuilder.Make(leftStyle, fontMgr))
  if (author) {
    leftBuilder.addText(author)
  }
  if (author && domain) {
    leftBuilder.pushStyle(new ck.TextStyle({
      color: ck.Color(...accentColor),
      fontFamilies: SERIF_FAMILIES,
      fontSize: 18,
      fontStyle: { weight: ck.FontWeight.Bold },
      heightMultiplier: 1.25,
    }))
    leftBuilder.addText('  ·  ')
    leftBuilder.pop()
  }
  if (domain) {
    leftBuilder.pushStyle(new ck.TextStyle({
      color: ck.Color(...META_INK),
      fontFamilies: MONO_FAMILIES,
      fontSize: 17,
      fontStyle: { weight: ck.FontWeight.Medium },
      heightMultiplier: 1.25,
    }))
    leftBuilder.addText(domain)
    leftBuilder.pop()
  }

  const leftPara = track(leftBuilder.build())
  leftPara.layout(MAIN_WIDTH_PX)
  const leftWidth = Math.ceil(leftPara.getMaxIntrinsicWidth())
  canvas.drawParagraph(leftPara, MAIN_LEFT_X_PX, FOOTER_TEXT_Y_PX)

  if (!tags) {
    return
  }

  const availableTagsWidth = MAIN_WIDTH_PX - leftWidth - FOOTER_TAGS_GAP_PX
  if (availableTagsWidth < FOOTER_TAGS_MIN_WIDTH_PX) {
    return
  }

  const tagsStyle = new ck.ParagraphStyle({
    maxLines: 1,
    ellipsis: '…',
    textAlign: ck.TextAlign.Right,
    textStyle: {
      color: ck.Color(...META_INK),
      fontFamilies: MONO_FAMILIES,
      fontSize: 17,
      fontStyle: { weight: ck.FontWeight.Medium },
      heightMultiplier: 1.25,
    },
  })
  const tagsBuilder = track(ck.ParagraphBuilder.Make(tagsStyle, fontMgr))
  tagsBuilder.addText(tags)
  const tagsPara = track(tagsBuilder.build())
  tagsPara.layout(availableTagsWidth)
  canvas.drawParagraph(tagsPara, MAIN_RIGHT_X_PX - availableTagsWidth, FOOTER_TEXT_Y_PX + 1)
}

function drawSpineColumn(
  ck: CanvasKit,
  canvas: Canvas,
  fontMgr: FontMgr,
  track: TrackFn,
  brand: RasterBrandEntry | null,
  brandTitle: string,
  subtitle: string,
  localeCode: string,
  accentColor: RGBColor,
): void {
  let cursorY = CONTENT_TOP_Y_PX

  if (brand) {
    canvas.drawImage(brand.image, SPINE_LEFT_X_PX, cursorY, null)
    cursorY += brand.targetH + 12
  }
  else if (brandTitle) {
    const brandStyle = new ck.ParagraphStyle({
      maxLines: 2,
      ellipsis: '…',
      textAlign: ck.TextAlign.Left,
      textStyle: {
        color: ck.Color(...BRAND_INK),
        fontFamilies: SERIF_FAMILIES,
        fontSize: 34,
        fontStyle: { weight: ck.FontWeight.SemiBold },
        heightMultiplier: 1.18,
      },
    })
    const brandBuilder = track(ck.ParagraphBuilder.Make(brandStyle, fontMgr))
    brandBuilder.addText(decodeHtmlEntities(brandTitle))
    const brandPara = track(brandBuilder.build())
    brandPara.layout(SPINE_WIDTH_PX)
    canvas.drawParagraph(brandPara, SPINE_LEFT_X_PX, cursorY)
    cursorY += Math.ceil(brandPara.getHeight()) + 12
  }

  if (subtitle && cursorY < SPINE_RULE_Y_PX - 40) {
    const subStyle = new ck.ParagraphStyle({
      maxLines: 3,
      ellipsis: '…',
      textAlign: ck.TextAlign.Left,
      textStyle: {
        color: ck.Color(...META_INK),
        fontFamilies: SERIF_FAMILIES,
        fontSize: 15,
        fontStyle: { weight: ck.FontWeight.Normal },
        heightMultiplier: 1.5,
      },
    })
    const subBuilder = track(ck.ParagraphBuilder.Make(subStyle, fontMgr))
    subBuilder.addText(decodeHtmlEntities(subtitle))
    const subPara = track(subBuilder.build())
    subPara.layout(SPINE_WIDTH_PX)
    canvas.drawParagraph(subPara, SPINE_LEFT_X_PX, cursorY)
  }

  fillRect(ck, canvas, track, SPINE_LEFT_X_PX, SPINE_RULE_Y_PX, 24, 2, accentColor)

  if (localeCode) {
    const codeStyle = new ck.ParagraphStyle({
      maxLines: 1,
      ellipsis: '…',
      textAlign: ck.TextAlign.Left,
      textStyle: {
        color: ck.Color(...META_INK),
        fontFamilies: MONO_FAMILIES,
        fontSize: 15,
        fontStyle: { weight: ck.FontWeight.Medium },
        heightMultiplier: 1.2,
        letterSpacing: 0.9,
      },
    })
    const codeBuilder = track(ck.ParagraphBuilder.Make(codeStyle, fontMgr))
    codeBuilder.addText(localeCode)
    const codePara = track(codeBuilder.build())
    codePara.layout(SPINE_WIDTH_PX)
    canvas.drawParagraph(codePara, SPINE_LEFT_X_PX, SPINE_BADGE_Y_PX)
  }
}

export async function renderOgImageBytes(options: OGImageOptions): Promise<Uint8Array> {
  const {
    title,
    lang = 'zh',
    category = '',
    date = '',
    author = '',
    domain = '',
    tags = '',
    brandTitle = '',
    brandImagePath,
    subtitle = '',
    localeCode = '',
    fonts = [],
    bgColor = PAPER_BG,
    accentColor = VERMILION_ACCENT,
  } = options

  const [ck, fontMgr, rasterBrand] = await Promise.all([
    getCanvasKit(),
    getFontManager(fonts),
    brandImagePath ? getRasterizedBrand(brandImagePath, SPINE_WIDTH_PX, BRAND_MAX_HEIGHT_PX) : Promise.resolve(null),
  ])

  const disposables: Deletable[] = []
  const track: TrackFn = (obj) => {
    disposables.push(obj)
    return obj
  }

  let pixels: Uint8Array
  try {
    const surface = ck.MakeSurface(OG_IMAGE_WIDTH_PX, OG_IMAGE_HEIGHT_PX)
    if (!surface) {
      throw new Error('Failed to create CanvasKit surface')
    }
    track(surface)

    const canvas = surface.getCanvas()
    drawCanvasFrame(ck, canvas, track, bgColor)

    if (fontMgr) {
      drawTopMeta(ck, canvas, fontMgr, track, decodeHtmlEntities(category), date, accentColor)

      const titlePara = layoutSteppedTitle(ck, fontMgr, track, title, lang)
      const titleHeight = titlePara.getHeight()
      const titleTop = Math.min(
        OG_CONTENT_CEILING_Y_PX - TITLE_BOTTOM_CLEARANCE_PX - titleHeight,
        Math.max(TITLE_BOX_TOP_Y_PX, Math.round(TITLE_BOX_TOP_Y_PX + (TITLE_BOX_HEIGHT_PX - titleHeight) / 2)),
      )
      canvas.drawParagraph(titlePara, MAIN_LEFT_X_PX, titleTop)

      drawBottomMeta(
        ck,
        canvas,
        fontMgr,
        track,
        decodeHtmlEntities(author),
        domain,
        decodeHtmlEntities(tags),
        accentColor,
      )
      drawSpineColumn(ck, canvas, fontMgr, track, rasterBrand, brandTitle, subtitle, localeCode, accentColor)
    }

    const rawPixels = canvas.readPixels(0, 0, {
      width: OG_IMAGE_WIDTH_PX,
      height: OG_IMAGE_HEIGHT_PX,
      colorType: ck.ColorType.RGBA_8888,
      alphaType: ck.AlphaType.Unpremul,
      colorSpace: ck.ColorSpace.SRGB,
    })
    if (!(rawPixels instanceof Uint8Array)) {
      throw new TypeError('Failed to read RGBA pixels from CanvasKit surface')
    }
    pixels = rawPixels
  }
  finally {
    for (let i = disposables.length - 1; i >= 0; i--) {
      disposables[i].delete()
    }
  }

  const pngBuffer = await sharp(pixels, {
    raw: {
      width: OG_IMAGE_WIDTH_PX,
      height: OG_IMAGE_HEIGHT_PX,
      channels: 4,
    },
  })
    .png({ compressionLevel: 2 })
    .toBuffer()

  return new Uint8Array(pngBuffer.buffer, pngBuffer.byteOffset, pngBuffer.byteLength)
}

interface WorkerRequest {
  id: number
  options: OGImageOptions
}

interface WorkerResponse {
  id: number
  bytes?: Uint8Array
  error?: string
}

if (!isMainThread && parentPort) {
  const port = parentPort
  port.on('message', async (message: WorkerRequest) => {
    try {
      const bytes = await renderOgImageBytes(message.options)
      const transferable = new Uint8Array(bytes)
      const response: WorkerResponse = { id: message.id, bytes: transferable }
      port.postMessage(response, [transferable.buffer])
    }
    catch (error) {
      const response: WorkerResponse = {
        id: message.id,
        error: error instanceof Error ? error.stack ?? error.message : String(error),
      }
      port.postMessage(response)
    }
  })
}
