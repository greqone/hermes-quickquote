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

/** One contiguous change between two draft snapshots (`[start, oldEnd)` became `[start, newEnd)`). */
export interface DraftEdit {
  readonly start: number
  readonly oldEnd: number
  readonly newEnd: number
}

/** Smallest single region that turns `prev` into `next` (common prefix + suffix), or null if equal. */
export function diffDrafts(prev: string, next: string): DraftEdit | null {
  if (prev === next) return null
  const max = Math.min(prev.length, next.length)
  let p = 0
  while (p < max && prev.charCodeAt(p) === next.charCodeAt(p)) p += 1
  let s = 0
  while (s < max - p && prev.charCodeAt(prev.length - 1 - s) === next.charCodeAt(next.length - 1 - s)) s += 1
  return { start: p, oldEnd: prev.length - s, newEnd: next.length - s }
}

/** `block` sits at `start` and occupies whole lines (its own line boundaries on both ends). */
export function isLineBoundedAt(draft: string, start: number, block: string): boolean {
  const end = start + block.length
  if (start < 0 || end > draft.length || draft.slice(start, end) !== block) return false
  return (start === 0 || draft[start - 1] === '\n') && (end === draft.length || draft[end] === '\n')
}

/** A quote the plugin inserted: its exact text and where it starts in the last known draft. */
export interface TrackedSpan {
  readonly start: number
  readonly block: string
}

function overlaps(aStart: number, aLen: number, bStart: number, bLen: number): boolean {
  return aStart < bStart + bLen && bStart < aStart + aLen
}

/**
 * Follow tracked quote spans from one draft snapshot to the next.
 *
 * Spans entirely before / after the edited region keep (or shift) their exact
 * position — so an identical paragraph the user types elsewhere is never
 * mistaken for the quote. A span the edit cut through is re-anchored only when
 * exactly one intact, untracked copy sits in the edited window; otherwise it is
 * reported lost (null). A span whose text or line boundaries changed (the user
 * edited the quote) is lost too. `claimed` spans (e.g. a quote just appended)
 * are never handed to another entry. Never guesses.
 */
export function reconcileSpans(
  prev: string,
  next: string,
  spans: readonly TrackedSpan[],
  claimed: readonly TrackedSpan[] = []
): Array<number | null> {
  const edit = diffDrafts(prev, next)
  const result: Array<number | null> = spans.map((span) => {
    if (!edit) return span.start
    const end = span.start + span.block.length
    if (end <= edit.start) return span.start
    if (span.start >= edit.oldEnd) return span.start + (edit.newEnd - edit.oldEnd)
    return null
  })

  if (edit) {
    spans.forEach((span, i) => {
      if (result[i] !== null) return
      const len = span.block.length
      const lo = Math.max(0, edit.start - len)
      const hi = Math.min(next.length, edit.newEnd + len)
      const candidates: number[] = []
      let from = lo
      for (;;) {
        const idx = next.indexOf(span.block, from)
        if (idx === -1 || idx + len > hi) break
        const taken =
          result.some((other, j) => j !== i && other !== null && overlaps(idx, len, other, spans[j]!.block.length)) ||
          claimed.some((c) => overlaps(idx, len, c.start, c.block.length))
        if (!taken && isLineBoundedAt(next, idx, span.block)) candidates.push(idx)
        from = idx + 1
      }
      result[i] = candidates.length === 1 ? candidates[0]! : null
    })
  }

  return result.map((start, i) => (start !== null && isLineBoundedAt(next, start, spans[i]!.block) ? start : null))
}

/**
 * Delete the quote occupying `[start, start + length)` and tidy the blank lines
 * around it. Only whitespace next to the span is touched; user text is never cut.
 */
export function removeSpan(draft: string, start: number, length: number): string {
  const before = draft.slice(0, start)
  const after = draft.slice(start + length)

  const beforeClean = before.trim() === '' ? '' : before.replace(/\n\s*$/, '')
  const afterClean = after.trim() === '' ? '' : after.replace(/^\s*\n/, '')

  if (!beforeClean) return afterClean
  if (!afterClean) {
    // Still ending on a quote? Keep the blank line so the caret lands below it.
    const lastLine = beforeClean.slice(beforeClean.lastIndexOf('\n') + 1)
    const endsOnQuote = lastLine.trimStart().startsWith('>') || lastLine.trimEnd().endsWith('</quote>')
    return endsOnQuote ? `${beforeClean}\n\n` : beforeClean
  }
  return `${beforeClean}\n\n${afterClean}`
}

/** Reference values may come back fenced (`@file:x` → @file:`x`); compare without fences. */
function withoutRefFences(text: string): string {
  return text.replace(/[`"']/g, '')
}

/**
 * Find the quote the plugin just appended in the host's post-paint readback:
 * the last `n` lines (n = the block's line count), accepted when they equal the
 * block or differ only by the reference fences Desktop adds while hydrating
 * chips. Null when the readback does not end with that quote.
 */
export function locateAppendedBlock(readback: string, block: string): TrackedSpan | null {
  const trimmed = readback.replace(/\s+$/, '')
  const lineCount = block.split('\n').length
  const lines = trimmed.split('\n')
  if (lines.length < lineCount) return null
  const candidate = lines.slice(-lineCount).join('\n')
  if (candidate !== block && withoutRefFences(candidate) !== withoutRefFences(block)) return null
  return { start: trimmed.length - candidate.length, block: candidate }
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
