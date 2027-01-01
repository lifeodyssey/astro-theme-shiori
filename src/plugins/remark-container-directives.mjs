import { visit } from 'unist-util-visit'

const admonitionTypes = {
  note: 'NOTE',
  tip: 'TIP',
  important: 'IMPORTANT',
  warning: 'WARNING',
  caution: 'CAUTION',
}

// Strict BCP 47 language tag syntax (language[-script][-region][-variant]*)
const BCP47_LANG_RE = /^[A-Z]{2,3}(?:-[A-Z]{4})?(?:-(?:[A-Z]{2}|\d{3}))?(?:-[A-Z0-9]{5,8})*$/i

/**
 * Validate and normalize a BCP 47 language tag (e.g. `zh-tw` -> `zh-TW`,
 * `zh-cn` -> `zh-CN`, `zh-hant-tw` -> `zh-Hant-TW`). Returns `null` for
 * empty, malformed, or unsafe values.
 */
export function normalizeBcp47LangTag(raw) {
  if (typeof raw !== 'string') {
    return null
  }
  const trimmed = raw.trim()
  if (!trimmed || !BCP47_LANG_RE.test(trimmed)) {
    return null
  }

  const subtags = trimmed.split('-')
  return subtags
    .map((subtag, index) => {
      if (index === 0) {
        return subtag.toLowerCase()
      }
      if (subtag.length === 4 && /^[A-Z]{4}$/i.test(subtag)) {
        return subtag[0].toUpperCase() + subtag.slice(1).toLowerCase()
      }
      if (subtag.length === 2 && /^[A-Z]{2}$/i.test(subtag)) {
        return subtag.toUpperCase()
      }
      return subtag.toLowerCase()
    })
    .join('-')
}

// Extract text from directive label
function getLabelText(node) {
  return node?.children
    ?.map(child => child.type === 'text' ? child.value : '')
    .join('')
    .trim() || ''
}

// Admonition Blocks
function createAdmonition(node, type, title) {
  node.data ??= {}
  node.data.hName = 'blockquote'
  node.data.hProperties = {
    className: [`admonition-${type}`],
  }

  node.children.unshift({
    type: 'paragraph',
    data: {
      hName: 'span',
      hProperties: {
        className: ['admonition-title'],
      },
    },
    children: [{ type: 'text', value: title }],
  })
}

// Collapsible Sections
function createFoldSection(node, title) {
  node.data ??= {}
  node.data.hName = 'details'

  node.children.unshift({
    type: 'paragraph',
    data: {
      hName: 'summary',
    },
    children: [{ type: 'text', value: title }],
  })
}

// Gallery Containers
function createGallery(node) {
  node.data ??= {}
  node.data.hName = 'div'
  node.data.hProperties = {
    className: ['gallery-container'],
  }
}

export function remarkContainerDirectives() {
  const githubAdmonitionRegex = new RegExp(
    `^\\s*\\[!(${Object.values(admonitionTypes).join('|')})\\]\\s*`,
    'i',
  )

  return (tree) => {
    // Handle :::type[title] syntax
    visit(tree, 'containerDirective', (node) => {
      const type = node.name
      const labelNode = node.children?.[0]

      // Admonition Blocks
      if (Object.hasOwn(admonitionTypes, type)) {
        // Optional [title] for admonitions
        let title = admonitionTypes[type]

        if (labelNode?.data?.directiveLabel) {
          const customTitle = getLabelText(labelNode)
          if (customTitle) {
            title = customTitle
          }
          node.children.shift()
        }

        createAdmonition(node, type, title)
        return
      }

      // Collapsible Sections
      if (type === 'fold') {
        // Require non-empty [title]
        const title = getLabelText(labelNode)
        if (!labelNode?.data?.directiveLabel || !title) {
          console.warn(`:::fold syntax requires [title] brackets with non-empty content`)
          return
        }

        node.children.shift()
        createFoldSection(node, title)
        return
      }

      // Gallery Containers
      if (type === 'gallery') {
        // Remove label if exists
        if (labelNode?.data?.directiveLabel) {
          node.children.shift()
        }

        createGallery(node)
        return
      }

      // Language Containers: :::lang[<code>] or :::lang{lang="<code>"}
      if (type === 'lang') {
        let rawLang = ''
        if (labelNode?.data?.directiveLabel) {
          rawLang = getLabelText(labelNode)
          node.children.shift()
        }
        if (!rawLang && typeof node.attributes?.lang === 'string') {
          rawLang = node.attributes.lang.trim()
        }

        const validatedLang = normalizeBcp47LangTag(rawLang)
        if (!validatedLang) {
          console.warn(`:::lang directive requires a valid BCP 47 language code (got "${rawLang}")`)
          return
        }

        node.data ??= {}
        node.data.hName = 'div'
        node.data.hProperties = {
          lang: validatedLang,
        }
      }
    })

    // Handle inline :lang[text]{lang="<code>"} syntax
    visit(tree, 'textDirective', (node) => {
      if (node.name !== 'lang') {
        return
      }

      const rawLang = typeof node.attributes?.lang === 'string' ? node.attributes.lang.trim() : ''
      const validatedLang = normalizeBcp47LangTag(rawLang)
      if (!validatedLang) {
        console.warn(`:lang directive requires a valid BCP 47 language code (got "${rawLang}")`)
        return
      }

      node.data ??= {}
      node.data.hName = 'span'
      node.data.hProperties = {
        lang: validatedLang,
      }
    })

    // Handle > [!TYPE] syntax
    visit(tree, 'blockquote', (node) => {
      const firstTextNode = node.children?.[0]?.children?.[0]
      if (firstTextNode?.type !== 'text') {
        return
      }

      const match = firstTextNode.value.match(githubAdmonitionRegex)
      if (!match) {
        return
      }

      const type = match[1].toLowerCase()
      if (!Object.hasOwn(admonitionTypes, type)) {
        return
      }
      const title = admonitionTypes[type]

      firstTextNode.value = firstTextNode.value.substring(match[0].length)

      createAdmonition(node, type, title)
    })
  }
}
