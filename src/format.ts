export type QuoteStyle = 'markdown' | 'labeled' | 'xml'

export interface FormatQuoteOptions {
  style: QuoteStyle
  isCode?: boolean
  codeLanguage?: string | null
  wrapCodeBlocks?: boolean
  maxChars?: number
}

export interface QuotePreview {
  singleLine: string
  lineCount: number
  charCount: number
  truncated: boolean
}

export const DEFAULT_MAX_QUOTE_CHARS = 4000
const PREVIEW_MAX_CHARS = 110

/**
 * Truncate a UTF-16 string to at most `maxChars` code units without splitting
 * a surrogate pair before the trailing ellipsis.
 */
export function safeTruncate(input: string, maxChars: number): { text: string; truncated: boolean } {
  if (maxChars <= 0 || input.length <= maxChars) {
    return { text: input, truncated: false }
  }

  let cut = Math.max(1, maxChars - 1)
  const lastCode = input.charCodeAt(cut - 1)
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    cut -= 1
  }
  const head = input.slice(0, cut).trimEnd()
  return {
    text: `${head}…`,
    truncated: true
  }
}

/**
 * Normalize line endings and trim leading/trailing blank lines while preserving
 * internal indentation (critical for quoted code blocks and structured lists).
 */
export function normalizeQuotedText(
  raw: string,
  maxChars: number = DEFAULT_MAX_QUOTE_CHARS,
  preserveTrailingWhitespace = false
): {
  text: string
  truncated: boolean
} {
  const unified = raw.replace(/\r\n?/g, '\n')
  const rawLines = unified.split('\n')

  let start = 0
  while (start < rawLines.length && (rawLines[start] ?? '').trim() === '') {
    start += 1
  }
  let end = rawLines.length - 1
  while (end >= start && (rawLines[end] ?? '').trim() === '') {
    end -= 1
  }

  if (start > end) {
    return { text: '', truncated: false }
  }

  const sliced = rawLines.slice(start, end + 1)

  // Dedent ONLY a literal shared whitespace prefix so tabs and spaces never cross-strip.
  let sharedPrefix: string | null = null
  for (const line of sliced) {
    if (line.trim().length === 0) continue
    const match = line.match(/^[ \t]*/)
    const prefix = match ? match[0] : ''
    if (sharedPrefix === null) {
      sharedPrefix = prefix
    } else {
      let i = 0
      const limit = Math.min(sharedPrefix.length, prefix.length)
      while (i < limit && sharedPrefix[i] === prefix[i]) {
        i += 1
      }
      sharedPrefix = sharedPrefix.slice(0, i)
    }
    if (sharedPrefix.length === 0) break
  }

  const prefixLen = sharedPrefix?.length ?? 0
  const dedented =
    prefixLen > 0
      ? sliced.map((line) => (line.trim().length === 0 ? '' : line.slice(prefixLen)))
      : sliced

  const cleaned = dedented
    .map((line) => (preserveTrailingWhitespace ? line : line.replace(/[ \t]+$/g, '')))
    .join('\n')

  return safeTruncate(cleaned, maxChars)
}

/**
 * Compute a safe fence length longer than any backtick run inside the quoted code.
 */
function safeFenceFor(code: string): string {
  const runs = code.match(/`+/g)
  let longest = 2
  if (runs) {
    for (const run of runs) {
      if (run.length > longest) longest = run.length
    }
  }
  return '`'.repeat(longest + 1)
}

function sanitizeLanguage(lang: string | null | undefined): string {
  if (!lang) return ''
  return lang.replace(/[^a-zA-Z0-9_+#.-]/g, '').slice(0, 32)
}

function prefixBlockquote(body: string): string {
  return body
    .split('\n')
    .map((line) => (line.length === 0 ? '>' : `> ${line}`))
    .join('\n')
}

/**
 * Format raw selected text into the exact quote block inserted into the composer.
 * Always returns the trimmed quote block WITHOUT trailing blank lines so callers
 * can compose or strip it deterministically.
 */
export function formatQuoteBlock(raw: string, opts: FormatQuoteOptions): string {
  const { text } = normalizeQuotedText(raw, opts.maxChars ?? DEFAULT_MAX_QUOTE_CHARS, Boolean(opts.isCode))
  if (!text) return ''

  const shouldFence = Boolean(opts.isCode && (opts.wrapCodeBlocks ?? true))
  const lang = shouldFence ? sanitizeLanguage(opts.codeLanguage) : ''
  const fence = shouldFence ? safeFenceFor(text) : ''
  const payload = shouldFence ? `${fence}${lang}\n${text}\n${fence}` : text

  switch (opts.style) {
    case 'xml': {
      // Escape only literal closing tags so code/comparisons (`a < b`) stay readable to models.
      const safeBody = payload.replace(/<\/quote>/gi, '&lt;/quote&gt;')
      return `<quote>\n${safeBody}\n</quote>`
    }
    case 'labeled': {
      return `> Quote:\n${prefixBlockquote(payload)}`
    }
    case 'markdown':
    default: {
      return prefixBlockquote(payload)
    }
  }
}

/**
 * Compose the next composer draft by appending `quoteBlock` as its own
 * paragraph. `prefix` is everything that precedes the block, so callers can
 * locate the block in the host's post-write readback.
 */
export function composeDraftParts(existingDraft: string, quoteBlock: string): { prefix: string; draft: string } {
  const block = quoteBlock.trim()
  if (!block) return { prefix: existingDraft, draft: existingDraft }

  if (existingDraft.trim().length === 0) {
    return { prefix: '', draft: `${block}\n\n` }
  }

  const trimmedEnd = existingDraft.replace(/[ \t]+$/g, '')
  const sep = trimmedEnd.endsWith('\n\n') ? '' : trimmedEnd.endsWith('\n') ? '\n' : '\n\n'
  const prefix = `${trimmedEnd}${sep}`

  return { prefix, draft: `${prefix}${block}\n\n` }
}

/**
 * Compose the next composer draft by inserting `quoteBlock` cleanly, leaving
 * a blank line ready for the user's follow-up comment below.
 */
export function composeDraftWithQuote(existingDraft: string, quoteBlock: string): string {
  return composeDraftParts(existingDraft, quoteBlock).draft
}

/**
 * A quote is a paragraph: it starts and ends on line boundaries AND is
 * separated from its neighbours by a blank line (or the draft edge). This keeps
 * a short quote (`> alpha`) from matching the first line of a longer quoted
 * block (`> alpha\n> beta`) or a line the user typed inside another paragraph.
 */
function isParagraphBounded(draft: string, start: number, end: number): boolean {
  if (start > 0 && draft[start - 1] !== '\n') return false
  if (end < draft.length && draft[end] !== '\n') return false
  const head = draft.slice(0, start)
  const tail = draft.slice(end)
  const headOk = head.trim() === '' || /\n[ \t]*\n$/.test(head)
  const tailOk = tail.trim() === '' || /^\n[ \t]*\n/.test(tail)
  return headOk && tailOk
}

/**
 * Find every exact, paragraph-bounded occurrence of `quoteBlock` in `draft`,
 * in source order.
 */
export function findExactBlockOccurrences(draft: string, quoteBlock: string): number[] {
  const block = quoteBlock.trim()
  if (!block || !draft) return []

  const hits: number[] = []
  let from = 0
  while (from <= draft.length - block.length) {
    const idx = draft.indexOf(block, from)
    if (idx === -1) break
    const end = idx + block.length
    if (isParagraphBounded(draft, idx, end)) {
      hits.push(idx)
      from = end
    } else {
      from = idx + 1
    }
  }
  return hits
}

/**
 * Remove one paragraph-bounded occurrence of `quoteBlock`, counted from the END
 * of the draft (`fromEnd = 0` → the last one).
 *
 * Quick Quote only ever appends, so the quotes it inserted are the trailing
 * occurrences of their text; identical paragraphs the user wrote earlier sit in
 * front of them and are never selected while tracked copies remain. Returns
 * `removed: false` (draft untouched) when that occurrence does not exist.
 */
export function removeQuoteFromDraft(
  draft: string,
  quoteBlock: string,
  fromEnd = 0
): { nextDraft: string; removed: boolean } {
  const block = quoteBlock.trim()
  if (!block || !draft || fromEnd < 0) {
    return { nextDraft: draft, removed: false }
  }

  const hits = findExactBlockOccurrences(draft, block)
  const targetIdx = hits[hits.length - 1 - fromEnd]
  if (targetIdx === undefined) {
    return { nextDraft: draft, removed: false }
  }

  const before = draft.slice(0, targetIdx)
  const after = draft.slice(targetIdx + block.length)

  const beforeClean = before.trim() === '' ? '' : before.replace(/\n\s*$/, '')
  const afterClean = after.trim() === '' ? '' : after.replace(/^\s*\n/, '')

  let combined: string
  if (!beforeClean && !afterClean) {
    combined = ''
  } else if (!beforeClean) {
    combined = afterClean
  } else if (!afterClean) {
    // Still ending on a quote? Keep the blank line so the caret lands below it.
    const lastLine = beforeClean.slice(beforeClean.lastIndexOf('\n') + 1)
    const endsOnQuote = lastLine.trimStart().startsWith('>') || lastLine.trimEnd().endsWith('</quote>')
    combined = endsOnQuote ? `${beforeClean}\n\n` : beforeClean
  } else {
    combined = `${beforeClean}\n\n${afterClean}`
  }

  return { nextDraft: combined, removed: true }
}

/**
 * Compact single-line summary for the per-session quote strip above the composer.
 */
export function createQuotePreview(raw: string, maxChars: number = PREVIEW_MAX_CHARS): QuotePreview {
  const { text } = normalizeQuotedText(raw)
  if (!text) {
    return { singleLine: '', lineCount: 0, charCount: 0, truncated: false }
  }

  const lineCount = text.split('\n').length
  const collapsed = text.replace(/\s+/g, ' ').trim()
  const truncated = safeTruncate(collapsed, maxChars)

  return {
    singleLine: truncated.text,
    lineCount,
    charCount: text.length,
    truncated: truncated.truncated
  }
}
