import { visit } from 'unist-util-visit'

const DEMOTED_TAG = {
  h1: 'h2',
  h2: 'h3',
  h3: 'h4',
  h4: 'h5',
  h5: 'h6',
  h6: 'h6',
}

const ABOUT_CONTENT_PATH_REGEX = /(?:^|\/)content\/about\//

function resolveVFilePath(file) {
  const rawPath = file?.path || file?.history?.[0] || ''
  if (rawPath instanceof URL) {
    return rawPath.pathname
  }
  return typeof rawPath === 'string' ? rawPath : ''
}

export function isAboutContentFile(file) {
  const filePath = resolveVFilePath(file)
  if (!filePath) {
    return false
  }
  return ABOUT_CONTENT_PATH_REGEX.test(filePath.replace(/\\/g, '/'))
}

const VOID_OR_MEDIA_TAGS = new Set([
  'img',
  'svg',
  'picture',
  'video',
  'audio',
  'canvas',
  'iframe',
  'object',
  'embed',
  'math',
])

function hasMeaningfulContent(node) {
  if (!node) {
    return false
  }
  if (node.type === 'text' || node.type === 'raw') {
    return typeof node.value === 'string' && node.value.trim().length > 0
  }
  if (node.type === 'comment') {
    return false
  }
  if (node.type === 'element') {
    if (VOID_OR_MEDIA_TAGS.has(node.tagName)) {
      return true
    }
    return Array.isArray(node.children) && node.children.some(hasMeaningfulContent)
  }
  return true
}

function stripEmptyHeadings(tree) {
  visit(tree, 'element', (node, index, parent) => {
    if (
      parent
      && typeof index === 'number'
      && Object.hasOwn(DEMOTED_TAG, node.tagName)
      && !hasMeaningfulContent(node)
    ) {
      parent.children.splice(index, 1)
      return index
    }
  })
}

/**
 * Strip empty `h1`..`h6` elements (no non-whitespace text and no non-empty
 * child elements) and then demote Markdown body headings by one level
 * (`h1`..`h5` -> `h2`..`h6`, clamping `h6` at `h6`) whenever a non-about
 * document contains at least one remaining `h1` element.
 *
 * Theme article templates already render the entry title as `<h1 class="post-title">`,
 * whereas `about.astro` renders Markdown `<Content />` directly without an outer
 * `<h1>`. Documents without an `h1` are left untouched.
 */
export function rehypeDemoteHeadings() {
  return (tree, file) => {
    stripEmptyHeadings(tree)

    if (isAboutContentFile(file)) {
      return
    }

    const headings = []
    let hasH1 = false

    visit(tree, 'element', (node) => {
      if (Object.hasOwn(DEMOTED_TAG, node.tagName)) {
        headings.push(node)
        if (node.tagName === 'h1') {
          hasH1 = true
        }
      }
    })

    if (!hasH1) {
      return
    }

    for (const heading of headings) {
      heading.tagName = DEMOTED_TAG[heading.tagName]
    }
  }
}
