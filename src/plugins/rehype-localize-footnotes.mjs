import { visit } from 'unist-util-visit'
import {
  formatFootnoteBackrefLabel,
  getAriaLabels,
  resolveVFileLocale,
} from '../i18n/aria.mjs'

const FOOTNOTE_REF_FROM_LABEL_REGEX = /^Back to (?:reference|content)\s+(\S.*)$/i
const FOOTNOTE_REF_FROM_HREF_REGEX = /^#(?:user-content-)?fnref-(.+)$/i

function isFootnoteBackref(node) {
  if (node.tagName !== 'a' || !node.properties) {
    return false
  }
  return Object.hasOwn(node.properties, 'dataFootnoteBackref')
    || Object.hasOwn(node.properties, 'data-footnote-backref')
}

function extractFootnoteRef(node) {
  const existingLabel = node.properties.ariaLabel ?? node.properties['aria-label']
  if (typeof existingLabel === 'string') {
    const labelMatch = existingLabel.trim().match(FOOTNOTE_REF_FROM_LABEL_REGEX)
    if (labelMatch?.[1]) {
      return labelMatch[1].trim()
    }
  }

  const href = node.properties.href
  if (typeof href === 'string') {
    const hrefMatch = href.trim().match(FOOTNOTE_REF_FROM_HREF_REGEX)
    if (hrefMatch?.[1]) {
      return hrefMatch[1].trim()
    }
  }

  return ''
}

/**
 * Localize GFM footnote section headings (`#footnote-label`) and back-reference
 * links (`a[data-footnote-backref]`) per document locale. Must run before
 * `rehypeHeadingAnchor` and Astro's `rehypeHeadingIds` so heading anchor ARIA
 * labels and Table of Contents entries stay synchronized.
 */
export function rehypeLocalizeFootnotes(options = {}) {
  const { defaultLocale = 'en' } = options

  return (tree, file) => {
    const locale = resolveVFileLocale(file, defaultLocale)
    const { ariaFootnotesHeading } = getAriaLabels(locale)

    visit(tree, 'element', (node) => {
      if (node.properties?.id === 'footnote-label') {
        node.children = [{ type: 'text', value: ariaFootnotesHeading }]
        return
      }

      if (isFootnoteBackref(node)) {
        const ref = extractFootnoteRef(node)
        if (Object.hasOwn(node.properties, 'aria-label')) {
          delete node.properties['aria-label']
        }
        node.properties.ariaLabel = formatFootnoteBackrefLabel(locale, ref)
      }
    })
  }
}
