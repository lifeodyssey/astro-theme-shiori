import { visit } from 'unist-util-visit'

/**
 * Serialize directive attributes back into `{...}` text when raw source
 * slicing cannot be used (e.g. synthetic AST nodes without `position` or
 * bracketed directives containing inline formatting).
 */
function serializeAttributes(attributes) {
  if (!attributes || typeof attributes !== 'object') {
    return ''
  }

  const parts = []
  for (const [key, value] of Object.entries(attributes)) {
    if (value === undefined || value === null) {
      continue
    }

    const strValue = String(value)
    if (strValue === '') {
      parts.push(key)
    }
    else if (/[\s"'=<>`]/.test(strValue)) {
      parts.push(`${key}="${strValue.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`)
    }
    else {
      parts.push(`${key}=${strValue}`)
    }
  }

  return parts.length > 0 ? `{${parts.join(' ')}}` : ''
}

/**
 * Restore unhandled `textDirective` nodes (such as timestamps `11:24`, ratios
 * `153:1`, `input:output`, DOIs, ports `:5001`, or dict literals `'l2':0.001`)
 * back to literal Markdown text before reading-time calculation and HTML
 * serialization.
 */
export function remarkTextDirectives() {
  return (tree, file) => {
    const source = typeof file?.value === 'string' ? file.value : null

    visit(tree, 'textDirective', (node, index, parent) => {
      if (!parent || typeof index !== 'number') {
        return
      }

      const children = Array.isArray(node.children) ? node.children : []
      const hasInlineFormatting = children.some(child => child.type !== 'text')

      const startOffset = node.position?.start?.offset
      const endOffset = node.position?.end?.offset
      const hasValidOffsets = source !== null
        && typeof startOffset === 'number'
        && typeof endOffset === 'number'
        && startOffset >= 0
        && endOffset >= startOffset
        && endOffset <= source.length

      if (hasValidOffsets && !hasInlineFormatting) {
        parent.children.splice(index, 1, {
          type: 'text',
          value: source.slice(startOffset, endOffset),
        })
        return index + 1
      }

      const serializedAttrs = serializeAttributes(node.attributes)
      if (children.length > 0) {
        parent.children.splice(
          index,
          1,
          { type: 'text', value: `:${node.name}[` },
          ...children,
          { type: 'text', value: `]${serializedAttrs}` },
        )
        return index + 1
      }

      parent.children.splice(index, 1, {
        type: 'text',
        value: `:${node.name}${serializedAttrs}`,
      })
      return index + 1
    })
  }
}
