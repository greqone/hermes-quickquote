import { describe, expect, it } from 'vitest'

import {
  composeDraftWithQuote,
  createQuotePreview,
  diffDrafts,
  formatQuoteBlock,
  hasTerminalSelectionDirective,
  locateAppendedBlock,
  mapSpansThroughKnownRewrite,
  normalizeQuotedText,
  predictDesktopHydration,
  preserveBareRefPunctuation,
  reconcileSpans,
  removeSpan,
  removeSpanWithEdit,
  shiftSpansThroughEdits,
  shiftThroughEdit
} from '../src/format'

describe('normalizeQuotedText', () => {
  it('normalizes CRLF endings and trims outer blank lines', () => {
    const res = normalizeQuotedText('\r\n  \r\nHello world\r\nSecond line  \r\n\r\n')
    expect(res).toEqual({ text: 'Hello world\nSecond line', truncated: false })
  })

  it('dedents common indentation while preserving relative indentation', () => {
    const res = normalizeQuotedText('    if (ok) {\n      return 42\n    }')
    expect(res.text).toBe('if (ok) {\n  return 42\n}')
  })

  it('returns empty string for whitespace-only input', () => {
    expect(normalizeQuotedText('   \n\t\n  ')).toEqual({ text: '', truncated: false })
  })

  it('truncates long text without splitting UTF-16 surrogate pairs', () => {
    const emoji = '🚀'.repeat(20) // 40 code units
    const res = normalizeQuotedText(emoji, 11)
    expect(res.truncated).toBe(true)
    expect(res.text.endsWith('…')).toBe(true)
    // Verify no lone high surrogate before ellipsis.
    const beforeEllipsis = res.text.charCodeAt(res.text.length - 2)
    expect(beforeEllipsis >= 0xd800 && beforeEllipsis <= 0xdbff).toBe(false)
  })
})

describe('formatQuoteBlock', () => {
  it('formats single and multi-line prose as clean markdown blockquotes', () => {
    expect(formatQuoteBlock('Single line', { style: 'markdown' })).toBe('> Single line')
    expect(formatQuoteBlock('Line 1\n\nLine 3', { style: 'markdown' })).toBe('> Line 1\n>\n> Line 3')
  })

  it('supports labeled and xml styles', () => {
    expect(formatQuoteBlock('Key point', { style: 'labeled' })).toBe('> Quote:\n> Key point')
    expect(formatQuoteBlock('Key point', { style: 'xml' })).toBe('<quote>\nKey point\n</quote>')
  })

  it('escapes nested </quote> closing tags in xml mode', () => {
    expect(formatQuoteBlock('a </quote> b', { style: 'xml' })).toBe('<quote>\na &lt;/quote&gt; b\n</quote>')
  })

  it('wraps code blocks in fenced markdown with safe backtick length when enabled', () => {
    const code = 'const x = ```nested```'
    const formatted = formatQuoteBlock(code, {
      style: 'markdown',
      isCode: true,
      codeLanguage: 'ts',
      wrapCodeBlocks: true
    })
    expect(formatted).toBe('> ````ts\n> const x = ```nested```\n> ````')
  })

  it('skips code fencing when wrapCodeBlocks is false', () => {
    const formatted = formatQuoteBlock('const x = 1', {
      style: 'markdown',
      isCode: true,
      codeLanguage: 'ts',
      wrapCodeBlocks: false
    })
    expect(formatted).toBe('> const x = 1')
  })

  it('sanitizes code language tags', () => {
    const formatted = formatQuoteBlock('x = 1', {
      style: 'markdown',
      isCode: true,
      codeLanguage: 'py\nmalicious',
      wrapCodeBlocks: true
    })
    expect(formatted).toBe('> ```pymalicious\n> x = 1\n> ```')
  })
})

describe('composeDraftWithQuote', () => {
  it('inserts into an empty draft with trailing blank line ready for typing', () => {
    expect(composeDraftWithQuote('', '> Quoted text')).toBe('> Quoted text\n\n')
    expect(composeDraftWithQuote('   ', '> Quoted text')).toBe('> Quoted text\n\n')
  })

  it('appends cleanly after existing draft text without duplicate blank lines', () => {
    expect(composeDraftWithQuote('Check this:', '> Point A')).toBe('Check this:\n\n> Point A\n\n')
    expect(composeDraftWithQuote('> Point A\n\n', '> Point B')).toBe('> Point A\n\n> Point B\n\n')
    expect(composeDraftWithQuote('Intro\n', '> Point A')).toBe('Intro\n\n> Point A\n\n')
  })
})

describe('position tracking (reconcileSpans)', () => {
  const span = (draft: string, block: string, nth = 0) => {
    let idx = -1
    for (let i = 0; i <= nth; i += 1) idx = draft.indexOf(block, idx + 1)
    return { start: idx, block }
  }

  it('keeps following a quote when the user types the same paragraph below it', () => {
    const prev = '> alpha\n\n'
    const next = '> alpha\n\nMy reply\n\n> alpha'
    expect(reconcileSpans(prev, next, [span(prev, '> alpha')])).toEqual([0])
  })

  it('shifts a quote when the user types above it', () => {
    const prev = 'Intro\n\n> alpha\n\n'
    const next = 'Intro, edited a lot\n\n> alpha\n\n'
    expect(reconcileSpans(prev, next, [span(prev, '> alpha')])).toEqual([next.indexOf('> alpha')])
  })

  it('loses a quote the user edited instead of re-matching it elsewhere', () => {
    const prev = '> alpha\n\nnote > alpha'
    const next = '> alpha EDITED\n\nnote > alpha'
    expect(reconcileSpans(prev, next, [span(prev, '> alpha')])).toEqual([null])
  })

  it('never re-anchors onto a line inside another tracked quote', () => {
    const xml = '<quote>\n```\n> alpha\n```\n</quote>'
    const prev = `> alpha\n\n${xml}\n\n`
    const spans = [span(prev, '> alpha'), span(prev, xml)]
    // The user deletes the first quote by hand.
    const next = `${xml}\n\n`
    expect(reconcileSpans(prev, next, spans)).toEqual([null, 0])
  })

  it('keeps a quote when only the blank line under it was replaced by a reply', () => {
    const prev = '> alpha\n\n'
    const next = '> alpha\nMy reply'
    expect(reconcileSpans(prev, next, [span(prev, '> alpha')])).toEqual([0])
  })

  it('re-anchors a span a known (plugin / hydration) edit cut through, only to a single intact candidate', () => {
    const prev = 'x\n> alpha\ny'
    const next = 'x\n\n> alpha\n\ny'
    expect(reconcileSpans(prev, next, [span(prev, '> alpha')], { knownEdit: true })).toEqual([3])
  })

  it('never re-anchors a span a user edit cut through (safe direction: lost)', () => {
    const prev = 'x\n> alpha\ny'
    const next = 'x\n\n> alpha\n\ny'
    expect(reconcileSpans(prev, next, [span(prev, '> alpha')])).toEqual([null])
  })

  it('reports a line-boundary break as lost', () => {
    const prev = '> alpha\n\n'
    const next = 'lead > alpha\n\n'
    expect(reconcileSpans(prev, next, [span(prev, '> alpha')])).toEqual([null])
  })

  it('does not hand a reserved (just appended) span to an older entry', () => {
    const prev = 'Intro'
    const next = 'Intro\n\n> alpha\n\n'
    const appended = { start: 7, block: '> alpha' }
    // An entry whose own text vanished must not adopt the newly appended copy.
    expect(
      reconcileSpans('> alpha\n\nIntro', next, [{ start: 0, block: '> alpha' }], { claimed: [appended], knownEdit: true })
    ).toEqual([null])
    expect(reconcileSpans(prev, next, [], { claimed: [appended], knownEdit: true })).toEqual([])
  })
})

describe('position tracking — ambiguity (adversarial)', () => {
  it('drops (never mis-assigns) a quote when the user deletes their own identical copy right next to it', () => {
    // [quote] [user copy] → user deletes their copy. Prefix-first diff says the
    // second block went, suffix-first says the first: the edit is ambiguous.
    const prev = '> alpha\n\n> alpha\n\n'
    const next = '> alpha\n\n'
    // Ambiguous → the strip entry is dropped and the draft left alone (safe direction).
    expect(reconcileSpans(prev, next, [{ start: 0, block: '> alpha' }])).toEqual([null])
  })

  it('never lets a quote survive by adopting the user copy when the quote itself was deleted', () => {
    // [user copy] [quote] → user deletes the QUOTE (second block).
    const prev = '> alpha\n\n> alpha\n\n'
    const next = '> alpha\n\n'
    const tracked = { start: 9, block: '> alpha' }
    // The only remaining `> alpha` is the user's; it must not become the tracked quote
    // unless the alignment is unambiguous — and here it is not.
    expect(reconcileSpans(prev, next, [tracked])).toEqual([null])
  })

  it('follows a known edit exactly even with identical neighbours', () => {
    const prev = '> dup\n\n> dup\n\n'
    // The plugin itself removed the first `> dup`: callers pass knownEdit and shift directly.
    const { text, edit } = removeSpanWithEdit(prev, 0, 5)
    expect(text).toBe('> dup\n\n')
    expect(shiftThroughEdit([{ start: 7, block: '> dup' }], edit)).toEqual([0])
  })
})

describe('position tracking — replacements (wave 3)', () => {
  const quote = '> Use the stable API.'

  it('loses a quote a pasted draft replaced, even when the paste repeats it below a heading', () => {
    const prev = `${quote}\n\n`
    const next = `Release notes\n\n${quote}\n\nSee the migration guide.`
    expect(reconcileSpans(prev, next, [{ start: 0, block: quote }], { replacedLength: prev.length })).toEqual([null])
  })

  it('loses a quote a pasted draft replaced, even when the paste repeats it at offset zero', () => {
    const prev = `${quote}\n\n`
    const next = `${quote}\n\nSee the migration guide.`
    expect(reconcileSpans(prev, next, [{ start: 0, block: quote }], { replacedLength: prev.length })).toEqual([null])
  })

  it('loses every quote on an opaque edit (undo, drop, multi-line selection)', () => {
    expect(reconcileSpans(`${quote}\n\n`, `${quote}\n\nx`, [{ start: 0, block: quote }], { opaque: true })).toEqual([
      null
    ])
  })

  it('keeps a quote far away from a small replacement elsewhere', () => {
    const prev = `${quote}\n\nMy draft has a tpyo here.`
    const next = `${quote}\n\nMy draft has a typo here.`
    expect(reconcileSpans(prev, next, [{ start: 0, block: quote }], { replacedLength: 4 })).toEqual([0])
  })

  it('still follows a plain follow-up typed after the quote', () => {
    expect(reconcileSpans(`${quote}\n\n`, `${quote}\n\nSee the migration guide.`, [{ start: 0, block: quote }])).toEqual([
      0
    ])
  })
  it('drops spans on a byte-identical draft when an opaque or selection-replacing edit was recorded', () => {
    const draft = '> Use stable API.\n\nFollow up'
    const spans = [{ start: 0, block: '> Use stable API.' }]
    expect(reconcileSpans(draft, draft, spans, { opaque: true })).toEqual([null])
    expect(reconcileSpans(draft, draft, spans, { replacedLength: 17 })).toEqual([null])
    expect(reconcileSpans(draft, draft, spans)).toEqual([0])
    expect(reconcileSpans(draft, draft, spans, { knownEdit: true, opaque: true })).toEqual([0])
  })
})

describe('preserveBareRefPunctuation', () => {
  it('fences bare Desktop references that end in sentence punctuation so setDraft keeps the punctuation', () => {
    expect(preserveBareRefPunctuation('Check @file:report.md.')).toMatchObject({
      text: 'Check @file:`report.md`.',
      lossless: true
    })
    expect(preserveBareRefPunctuation('See @url:https://a.com/x, and @file:b.ts?!')).toMatchObject({
      text: 'See @url:`https://a.com/x`, and @file:`b.ts`?!',
      lossless: true
    })
    expect(preserveBareRefPunctuation('Use @folder:..')).toMatchObject({
      text: 'Use @folder:`..`',
      lossless: true
    })
  })

  it('leaves already-fenced refs, non-punctuated bare refs, and non-Desktop @tokens untouched', () => {
    expect(preserveBareRefPunctuation('Check @file:`report.md.` and @file:"a.md". and @user:alice.')).toMatchObject({
      text: 'Check @file:`report.md.` and @file:"a.md". and @user:alice.',
      lossless: true,
      edits: []
    })
    expect(preserveBareRefPunctuation('Check @file:report.md')).toMatchObject({
      text: 'Check @file:report.md',
      lossless: true,
      edits: []
    })
  })

  it('picks an alternate fence delimiter when the stem contains backticks or double quotes', () => {
    expect(preserveBareRefPunctuation('Check @file:a`b.')).toMatchObject({
      text: 'Check @file:"a`b".',
      lossless: true
    })
    expect(preserveBareRefPunctuation('Check @file:a`"b.')).toMatchObject({
      text: "Check @file:'a`\"b'.",
      lossless: true
    })
  })

  it('reports lossless=false when a punctuated bare reference cannot be fenced safely', () => {
    expect(preserveBareRefPunctuation('Check @file:.')).toMatchObject({
      text: 'Check @file:.',
      lossless: false
    })
    expect(preserveBareRefPunctuation('Check @file:a`b"c\'.')).toMatchObject({
      text: 'Check @file:a`b"c\'.',
      lossless: false
    })
  })

  it('maps exact span offsets across disjoint reference rewrites surrounding duplicate text', () => {
    const before = '@file:one.md.\n\n> Use stable API.\n\n> Use stable API.\n\n@file:two.md.'
    const after = '@file:`one.md`.\n\n> Use stable API.\n\n> Use stable API.\n\n@file:`two.md`.\n\n> Second excerpt.\n\n'
    const quote1Start = before.indexOf('> Use stable API.')
    const quote2Start = after.indexOf('> Second excerpt.')
    const mapped = mapSpansThroughKnownRewrite(
      before,
      after,
      [{ start: quote1Start, block: '> Use stable API.' }],
      { claimed: [{ start: quote2Start, block: '> Second excerpt.' }], prefixOnly: true }
    )
    expect(mapped).toEqual([after.indexOf('> Use stable API.')])
    expect(predictDesktopHydration('See @file:a.ts and @file:b.ts').edits).toHaveLength(2)
    expect(
      shiftSpansThroughEdits(
        [{ start: 10, block: 'mid' }],
        [
          { start: 0, oldEnd: 5, newEnd: 7 },
          { start: 20, oldEnd: 25, newEnd: 27 }
        ]
      )
    ).toEqual([12])

    // W6-02: trailing spaces before append + all-3-delimiter bare ref fallback stay exact.
    const withSpaces = '@file:one.md.\n\n> Use stable API.\n\n> Use stable API.\n\n@file:two.md.  '
    expect(
      mapSpansThroughKnownRewrite(
        withSpaces,
        after,
        [{ start: withSpaces.indexOf('> Use stable API.'), block: '> Use stable API.' }],
        { claimed: [{ start: quote2Start, block: '> Second excerpt.' }], prefixOnly: true }
      )
    ).toEqual([after.indexOf('> Use stable API.')])

    const all3 = '@file:one.md.\n\n> Use stable API.\n\n> Use stable API.\n\n@file:a`b"c\''
    const all3After = '@file:`one.md`.\n\n> Use stable API.\n\n> Use stable API.\n\n@file:a`b"c\'\n\n> Second excerpt.\n\n'
    expect(predictDesktopHydration('@file:a`b"c\'')).toEqual({ text: '@file:a`b"c\'', edits: [] })
    expect(
      mapSpansThroughKnownRewrite(
        all3,
        all3After,
        [{ start: all3.indexOf('> Use stable API.'), block: '> Use stable API.' }],
        { claimed: [{ start: all3After.indexOf('> Second excerpt.'), block: '> Second excerpt.' }], prefixOnly: true }
      )
    ).toEqual([all3After.indexOf('> Use stable API.')])
  })

  it('detects @terminal: directives that Desktop transport freezer would resolve (W6-01)', () => {
    expect(hasTerminalSelectionDirective('Example: @terminal:demo:10-12.')).toBe(true)
    expect(hasTerminalSelectionDirective('Example: @terminal:`live:1-2`')).toBe(true)
    expect(hasTerminalSelectionDirective('Plain @file:report.md and @terminal:.')).toBe(false)
  })
})

describe('removeSpan', () => {
  it('removes a quote and the blank lines it owned, keeping user prose', () => {
    const draft = '> Point A\n\n> Point B\n\nWhat about Point A?'
    expect(removeSpan(draft, draft.indexOf('> Point B'), '> Point B'.length)).toBe('> Point A\n\nWhat about Point A?')
  })

  it('returns an empty draft when the only quote goes', () => {
    expect(removeSpan('> Point A\n\n', 0, 9)).toBe('')
  })

  it('keeps the caret line under a remaining trailing quote', () => {
    const draft = '> Point A\n\n> Point B\n\n'
    expect(removeSpan(draft, draft.indexOf('> Point B'), 9)).toBe('> Point A\n\n')
  })

  it('never touches an identical paragraph written after the quote', () => {
    const draft = '> alpha\n\nMy reply\n\n> alpha'
    expect(removeSpan(draft, 0, 7)).toBe('My reply\n\n> alpha')
  })
})

describe('locateAppendedBlock', () => {
  it('finds the appended quote at the end of the painted draft', () => {
    expect(locateAppendedBlock('Note\n\n> a\n> b\n\n', '> a\n> b')).toEqual({ start: 6, block: '> a\n> b' })
  })

  it('accepts reference fences Desktop adds while hydrating chips, and tracks the painted text', () => {
    const painted = 'See @file:`existing.md`\n\n> See @file:`notes.md`\n\n'
    expect(locateAppendedBlock(painted, '> See @file:notes.md')).toEqual({
      start: painted.indexOf('> See'),
      block: '> See @file:`notes.md`'
    })
  })

  it('accepts a bare reference whose sentence punctuation Desktop shed while hydrating', () => {
    const painted = '> Review @file:`report.md`\n\n'
    expect(locateAppendedBlock(painted, '> Review @file:report.md.')).toEqual({
      start: 0,
      block: '> Review @file:`report.md`'
    })
  })

  it('locates a block mixing bare refs and punctuated refs after Desktop hydration', () => {
    const painted = '> See @file:`other.ts` and @file:`report.md`.\n\n'
    expect(locateAppendedBlock(painted, '> See @file:other.ts and @file:report.md.')).toEqual({
      start: 0,
      block: '> See @file:`other.ts` and @file:`report.md`.'
    })
  })

  it('does not treat punctuation inside a fenced reference as sheddable', () => {
    expect(locateAppendedBlock('> See @file:`a.md`\n\n', '> See @file:`a.md.`')).toBeNull()
  })

  it('refuses when the draft does not end with the quote', () => {
    expect(locateAppendedBlock('> other\n\n', '> a')).toBeNull()
  })
})

describe('diffDrafts', () => {
  it('returns the single changed region', () => {
    expect(diffDrafts('abcXdef', 'abcYYdef')).toEqual({ start: 3, oldEnd: 4, newEnd: 5 })
    expect(diffDrafts('same', 'same')).toBeNull()
  })
})

describe('createQuotePreview', () => {
  it('collapses whitespace, counts lines, and truncates long previews', () => {
    const multi = createQuotePreview('First line\nSecond line\nThird line')
    expect(multi).toEqual({
      singleLine: 'First line Second line Third line',
      lineCount: 3,
      charCount: 33,
      truncated: false
    })

    const long = createQuotePreview('word '.repeat(40), 30)
    expect(long.truncated).toBe(true)
    expect(long.singleLine.length).toBeLessThanOrEqual(30)
    expect(long.singleLine.endsWith('…')).toBe(true)
  })
})
