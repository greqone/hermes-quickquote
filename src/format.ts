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

/**
 * Smallest single region that turns `prev` into `next`. `suffixFirst` grows
 * the common suffix before the prefix: when text repeats around the edit both
 * alignments are equally valid, and callers compare them to detect ambiguity.
 */
export function diffDrafts(prev: string, next: string, suffixFirst = false): DraftEdit | null {
  if (prev === next) return null
  const max = Math.min(prev.length, next.length)
  const commonPrefix = (limit: number) => {
    let p = 0
    while (p < limit && prev.charCodeAt(p) === next.charCodeAt(p)) p += 1
    return p
  }
  const commonSuffix = (limit: number) => {
    let s = 0
    while (s < limit && prev.charCodeAt(prev.length - 1 - s) === next.charCodeAt(next.length - 1 - s)) s += 1
    return s
  }
  let p: number
  let s: number
  if (suffixFirst) {
    s = commonSuffix(max)
    p = commonPrefix(max - s)
  } else {
    p = commonPrefix(max)
    s = commonSuffix(max - p)
  }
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

/** Line-bounded occurrences of `block` in `draft` that do not overlap any `taken` span. */
function freeOccurrences(draft: string, block: string, taken: readonly TrackedSpan[]): number[] {
  const hits: number[] = []
  let from = 0
  for (;;) {
    const idx = draft.indexOf(block, from)
    if (idx === -1) break
    if (isLineBoundedAt(draft, idx, block) && !taken.some((t) => overlaps(idx, block.length, t.start, t.block.length))) {
      hits.push(idx)
    }
    from = idx + 1
  }
  return hits
}

/** Shift span starts through one known edit; spans the edit touches become null. */
export function shiftThroughEdit(spans: readonly TrackedSpan[], edit: DraftEdit | null): Array<number | null> {
  return spans.map((span) => {
    if (!edit) return span.start
    if (span.start + span.block.length <= edit.start) return span.start
    if (span.start >= edit.oldEnd) return span.start + (edit.newEnd - edit.oldEnd)
    return null
  })
}

/** Slack (chars) around a user replacement's bound, for line breaks counted differently. */
const REPLACE_SLACK = 2

/**
 * Re-anchor spans a KNOWN edit (the plugin's own write plus Desktop's chip
 * hydration) cut through: only when no free copy of the span's text vanished
 * and exactly one copy sits in the edited window. Never used for user edits.
 */
function reanchorKnown(
  prev: string,
  next: string,
  spans: readonly TrackedSpan[],
  claimed: readonly TrackedSpan[],
  edit: DraftEdit,
  result: Array<number | null>
): void {
  spans.forEach((span, i) => {
    if (result[i] !== null) return
    const othersPrev = spans.filter((_, j) => j !== i)
    const othersNext: TrackedSpan[] = [...claimed]
    result.forEach((start, j) => {
      if (j !== i && start !== null) othersNext.push({ start, block: spans[j]!.block })
    })
    const before = freeOccurrences(prev, span.block, othersPrev).length
    const after = freeOccurrences(next, span.block, othersNext)
    if (before !== after.length) return
    const lo = edit.start - span.block.length
    const hi = edit.newEnd + span.block.length
    const inWindow = after.filter((idx) => idx >= lo && idx + span.block.length <= hi)
    result[i] = inWindow.length === 1 ? inWindow[0]! : null
  })
}

export interface ReconcileOptions {
  /** Spans reserved for a quote being added; never handed to another entry. */
  readonly claimed?: readonly TrackedSpan[]
  /** The plugin made this edit (its own write + the host's chip hydration). */
  readonly knownEdit?: boolean
  /**
   * Upper bound on the text a user edit replaced (a selection typed / pasted
   * over). The smallest diff can make a replaced quote look untouched when the
   * new text repeats it, so every span within that distance of the change is
   * lost.
   */
  readonly replacedLength?: number
  /** A user edit of unknown extent (undo / redo / spelling replacement): any change loses every span. */
  readonly opaque?: boolean
}

/**
 * Follow tracked quote spans from one draft snapshot to the next.
 *
 * User edits: a span keeps (or shifts) its exact position only when it lies
 * outside the change under BOTH extreme diff alignments (common prefix first
 * and common suffix first), so repeated text around an insertion or deletion
 * can never move it onto identical text the user typed. A replaced selection
 * (`replacedLength`) can hide inside a smaller diff when the new text repeats
 * the old — every span near it is lost. `opaque` edits drop everything. A span
 * is never re-found by searching for its text: when in doubt it is lost (null).
 *
 * Known edits (the plugin's own writes) may re-anchor a span the hydration
 * diff cut through, see `reanchorKnown`. Spans whose text or line boundaries
 * changed are always lost.
 */
export function reconcileSpans(
  prev: string,
  next: string,
  spans: readonly TrackedSpan[],
  options: ReconcileOptions = {}
): Array<number | null> {
  const { claimed = [], knownEdit = false, replacedLength = 0, opaque = false } = options
  const validate = (starts: Array<number | null>) =>
    starts.map((start, i) => (start !== null && isLineBoundedAt(next, start, spans[i]!.block) ? start : null))

  const primary = diffDrafts(prev, next)
  if (!primary) {
    if (!knownEdit && (opaque || replacedLength > 0)) return spans.map(() => null)
    return validate(spans.map((span) => span.start))
  }
  if (!knownEdit && opaque) return spans.map(() => null)

  if (knownEdit) {
    const result = shiftThroughEdit(spans, primary)
    reanchorKnown(prev, next, spans, claimed, primary, result)
    return validate(result)
  }

  // User edit: both extreme alignments must agree on every span.
  const alternate = diffDrafts(prev, next, true)!
  const viaPrefix = shiftThroughEdit(spans, primary)
  const viaSuffix = shiftThroughEdit(spans, alternate)
  const agreed = viaPrefix.map((start, i) => (start === viaSuffix[i] ? start : null))

  if (replacedLength > 0) {
    // A replaced selection [a, a+L) always lies within
    // [suffixDiff.oldEnd - L, prefixDiff.start + L): any span near that hull is lost.
    const lo = Math.min(primary.start, alternate.start) - replacedLength - REPLACE_SLACK
    const hi = Math.max(primary.oldEnd, alternate.oldEnd) + replacedLength + REPLACE_SLACK
    spans.forEach((span, i) => {
      if (overlaps(span.start, span.block.length, lo, hi - lo)) agreed[i] = null
    })
  }
  return validate(agreed)
}

/**
 * Delete the quote occupying `[start, start + length)` and tidy the blank lines
 * around it. Only whitespace next to the span is touched; user text is never
 * cut. Also returns the exact edit, so other tracked spans can be shifted
 * through it without re-diffing.
 */
export function removeSpanWithEdit(draft: string, start: number, length: number): { text: string; edit: DraftEdit } {
  const before = draft.slice(0, start)
  const after = draft.slice(start + length)

  const beforeClean = before.trim() === '' ? '' : before.replace(/\n\s*$/, '')
  const afterClean = after.trim() === '' ? '' : after.replace(/^\s*\n/, '')

  let joiner: string
  if (!beforeClean) {
    joiner = ''
  } else if (!afterClean) {
    // Still ending on a quote? Keep the blank line so the caret lands below it.
    const lastLine = beforeClean.slice(beforeClean.lastIndexOf('\n') + 1)
    const endsOnQuote = lastLine.trimStart().startsWith('>') || lastLine.trimEnd().endsWith('</quote>')
    joiner = endsOnQuote ? '\n\n' : ''
  } else {
    joiner = '\n\n'
  }

  const editStart = beforeClean.length
  const oldEnd = draft.length - afterClean.length
  return {
    text: `${beforeClean}${joiner}${afterClean}`,
    edit: { start: editStart, oldEnd, newEnd: editStart + joiner.length }
  }
}

/** `removeSpanWithEdit` without the edit. */
export function removeSpan(draft: string, start: number, length: number): string {
  return removeSpanWithEdit(draft, start, length).text
}

/** Desktop's composer reference token (reference-kinds.ts `REFERENCE_PATTERN`). */
const DESKTOP_REFERENCE_TOKEN =
  /@(file|folder|url|image|tool|line|terminal|session):(`[^`\n]+`|"[^"\n]+"|'[^'\n]+'|\S+)/g

/** Desktop's terminal-selection directive pattern (store/composer.ts `TERMINAL_REF_RE`). */
const DESKTOP_TERMINAL_REF_TOKEN = /@terminal:(`[^`\n]+`|"[^"\n]+"|'[^'\n]+'|\S+)/g

function isFencedRefValue(raw: string): boolean {
  if (raw.length < 2) return false
  const head = raw[0]
  return (head === '`' || head === '"' || head === "'") && raw[raw.length - 1] === head
}

/**
 * True when `text` contains a `@terminal:` token that Desktop's
 * `freezeComposerTransportPayload` (store/composer.ts) would resolve as a live
 * terminal selection — blocking send/queue/steer on a missing label or
 * replacing the quoted token with unrelated terminal output on a collision.
 */
export function hasTerminalSelectionDirective(text: string): boolean {
  DESKTOP_TERMINAL_REF_TOKEN.lastIndex = 0
  for (const match of text.matchAll(DESKTOP_TERMINAL_REF_TOKEN)) {
    const raw = match[1] ?? ''
    const value = (isFencedRefValue(raw) ? raw.slice(1, -1) : raw).replace(/[,.;!?]+$/, '').trim()
    if (value.length > 0) return true
  }
  return false
}

function fenceRefStem(stem: string): string | null {
  if (stem.length === 0) return null
  if (!stem.includes('`')) return `\`${stem}\``
  if (!stem.includes('"')) return `"${stem}"`
  if (!stem.includes("'")) return `'${stem}'`
  return null
}

/**
 * Preserve trailing sentence punctuation on bare Desktop references before
 * calling whole-draft `setDraft`. Desktop's `renderComposerContents` hydrates
 * bare `@kind:value.` tokens through `unwrapReferenceValue`, which strips
 * trailing `[,.;!?]+` from unfenced values. Fencing the stem keeps the
 * punctuation outside the chip (`@file:`report.md`.`) so it survives intact,
 * and a parent-directory token (`..`) is fenced whole (`@folder:`..``) so
 * Desktop does not turn it into an empty chip.
 * Returns `lossless: false` when a bare reference has trailing punctuation
 * whose stem cannot be fenced (e.g. `@file:.` or a stem containing all three
 * quote delimiters) — callers refuse writes rather than drop user text.
 */
export function preserveBareRefPunctuation(text: string): {
  text: string
  lossless: boolean
  edits: readonly DraftEdit[]
} {
  let lossless = true
  const edits: DraftEdit[] = []
  const next = text.replace(DESKTOP_REFERENCE_TOKEN, (match, kind: string, raw: string, offset: number) => {
    if (isFencedRefValue(raw)) return match
    const trailing = raw.match(/^(.*?)([,.;!?]+)$/)
    if (!trailing) return match
    const stem = trailing[1]!
    const punct = trailing[2]!
    // Literal parent-directory reference (`@folder:..` / `@file:..`): fence the
    // whole `..` token so Desktop preserves it as a chip value instead of empty.
    if (raw === '..') {
      const replacement = `@${kind}:\`..\``
      edits.push({ start: offset, oldEnd: offset + match.length, newEnd: offset + replacement.length })
      return replacement
    }
    const fenced = fenceRefStem(stem)
    if (!fenced) {
      lossless = false
      return match
    }
    const replacement = `@${kind}:${fenced}${punct}`
    edits.push({ start: offset, oldEnd: offset + match.length, newEnd: offset + replacement.length })
    return replacement
  })
  return { text: next, lossless, edits }
}

/**
 * Predict Desktop's deterministic `renderComposerContents` reference hydration
 * (`rich-editor.ts` `unquoteRef` + `quoteRefValue`), returning both the hydrated
 * text and the sorted, non-overlapping edits that produced it.
 */
export function predictDesktopHydration(text: string): { text: string; edits: readonly DraftEdit[] } {
  const edits: DraftEdit[] = []
  const next = text.replace(DESKTOP_REFERENCE_TOKEN, (match, kind: string, raw: string, offset: number) => {
    const value = isFencedRefValue(raw) ? raw.slice(1, -1) : raw.replace(/[,.;!?]+$/, '')
    // Mirrors Desktop `quoteRefValue` -> `formatRefValue`: empty falls back to ``,
    // and a value containing all three delimiters (`, ", ') stays bare.
    const quoted = value.length === 0 ? '``' : (fenceRefStem(value) ?? value)
    const replacement = `@${kind}:${quoted}`
    if (replacement === match) return match
    edits.push({ start: offset, oldEnd: offset + match.length, newEnd: offset + replacement.length })
    return replacement
  })
  return { text: next, edits }
}

/**
 * Shift spans through a sorted list of non-overlapping edits expressed in
 * `before` coordinates. Any span overlapped by an edit becomes null.
 */
export function shiftSpansThroughEdits(
  spans: readonly TrackedSpan[],
  edits: readonly DraftEdit[]
): Array<number | null> {
  if (edits.length === 0) return spans.map((s) => s.start)
  return spans.map((span) => {
    const spanEnd = span.start + span.block.length
    let delta = 0
    for (const edit of edits) {
      if (edit.oldEnd <= span.start) {
        delta += edit.newEnd - edit.oldEnd
      } else if (edit.start >= spanEnd) {
        break
      } else {
        return null
      }
    }
    return span.start + delta
  })
}

/**
 * Exact offset mapping across a plugin-initiated whole-draft write (punctuation
 * fencing + Desktop chip hydration, plus an optional trailing append when
 * `prefixOnly` is true). Avoids collapsing disjoint reference rewrites into a
 * single wide diff or searching by text when identical copies exist nearby.
 * Returns null if `after` did not match the predicted hydration (caller falls
 * back to `reconcileSpans`).
 */
export function mapSpansThroughKnownRewrite(
  before: string,
  after: string,
  spans: readonly TrackedSpan[],
  options: { claimed?: readonly TrackedSpan[]; prefixOnly?: boolean } = {}
): Array<number | null> | null {
  const { claimed = [], prefixOnly = false } = options
  const pre = preserveBareRefPunctuation(before)
  const hyd = predictDesktopHydration(pre.text)

  if (prefixOnly) {
    const prefix = hyd.text.trim().length === 0 ? '' : hyd.text.replace(/[ \t]+$/g, '').replace(/\n+$/, '')
    if (!after.startsWith(prefix)) return null
    if (prefix.length > 0 && after.length > prefix.length && after[prefix.length] !== '\n') {
      return null
    }
  } else if (after !== hyd.text) {
    return null
  }

  const afterPre = shiftSpansThroughEdits(spans, pre.edits)
  const used: Array<[number, number]> = claimed.map((c) => [c.start, c.start + c.block.length])
  const overlapsUsed = (start: number, end: number) => used.some(([a, b]) => start < b && end > a)

  return spans.map((span, i) => {
    const midStart = afterPre[i]
    if (midStart === null || midStart === undefined) return null
    const [finalStart] = shiftSpansThroughEdits([{ start: midStart, block: span.block }], hyd.edits)
    if (finalStart === null || finalStart === undefined) return null
    const finalEnd = finalStart + span.block.length
    if (finalStart < 0 || finalEnd > after.length) return null
    if (after.slice(finalStart, finalEnd) !== span.block) return null
    if (!isLineBoundedAt(after, finalStart, span.block)) return null
    if (overlapsUsed(finalStart, finalEnd)) return null
    used.push([finalStart, finalEnd])
    return finalStart
  })
}

/**
 * A reference's canonical form, as Desktop hydrates it into a chip: fences
 * dropped, and a bare value sheds trailing sentence punctuation
 * (`@file:report.md.` → `@file:report.md`, reference-kinds.ts
 * `unwrapReferenceValue`).
 */
function canonicalReferences(text: string): string {
  return text.replace(DESKTOP_REFERENCE_TOKEN, (_match, kind: string, raw: string) => {
    return `@${kind}:${isFencedRefValue(raw) ? raw.slice(1, -1) : raw.replace(/[,.;!?]+$/, '')}`
  })
}

/**
 * Find the quote the plugin just appended in the host's post-paint readback:
 * the last `n` lines (n = the block's line count), accepted when they equal the
 * block or differ only by how Desktop hydrates references into chips (fences,
 * preserved or shed sentence punctuation). The painted text is what gets tracked.
 * Null when the readback does not end with that quote (then it is not tracked).
 */
export function locateAppendedBlock(readback: string, block: string): TrackedSpan | null {
  const trimmed = readback.replace(/\s+$/, '')
  const lineCount = block.split('\n').length
  const lines = trimmed.split('\n')
  if (lines.length < lineCount) return null
  const candidate = lines.slice(-lineCount).join('\n')
  const preserved = preserveBareRefPunctuation(block).text
  const canonCandidate = canonicalReferences(candidate)
  if (
    candidate !== block &&
    candidate !== preserved &&
    canonCandidate !== canonicalReferences(block) &&
    canonCandidate !== canonicalReferences(preserved)
  ) {
    return null
  }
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
