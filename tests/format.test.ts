import { describe, expect, it } from 'vitest'

import {
  composeDraftWithQuote,
  createQuotePreview,
  findExactBlockOccurrences,
  formatQuoteBlock,
  normalizeQuotedText,
  removeQuoteFromDraft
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

describe('composeDraftWithQuote & removeQuoteFromDraft', () => {
  it('inserts into an empty draft with trailing blank line ready for typing', () => {
    expect(composeDraftWithQuote('', '> Quoted text')).toBe('> Quoted text\n\n')
    expect(composeDraftWithQuote('   ', '> Quoted text')).toBe('> Quoted text\n\n')
  })

  it('appends cleanly after existing draft text without duplicate blank lines', () => {
    expect(composeDraftWithQuote('Check this:', '> Point A')).toBe('Check this:\n\n> Point A\n\n')
    expect(composeDraftWithQuote('> Point A\n\n', '> Point B')).toBe('> Point A\n\n> Point B\n\n')
    expect(composeDraftWithQuote('Intro\n', '> Point A')).toBe('Intro\n\n> Point A\n\n')
  })

  it('removes a single quote and cleans up to empty draft', () => {
    const draft = composeDraftWithQuote('', '> Point A')
    expect(removeQuoteFromDraft(draft, '> Point A')).toEqual({ nextDraft: '', removed: true })
  })

  it('removes one quote while preserving remaining quotes and user prose', () => {
    const d1 = composeDraftWithQuote('', '> Point A')
    const d2 = composeDraftWithQuote(d1, '> Point B')
    const withComment = `${d2}What about Point A?`

    const removed = removeQuoteFromDraft(withComment, '> Point B')
    expect(removed).toEqual({
      nextDraft: '> Point A\n\nWhat about Point A?',
      removed: true
    })
  })

  it('preserves trailing newline when removing second of two quotes with no comment yet', () => {
    const d1 = composeDraftWithQuote('', '> Point A')
    const d2 = composeDraftWithQuote(d1, '> Point B')
    expect(removeQuoteFromDraft(d2, '> Point B')).toEqual({
      nextDraft: '> Point A\n\n',
      removed: true
    })
  })

  it('never removes an identical paragraph the user typed before the quote', () => {
    // Manual `> same` + note, then Quick Quote appends `> same`.
    const draft = composeDraftWithQuote('> same\n\nmy note', '> same')
    expect(draft).toBe('> same\n\nmy note\n\n> same\n\n')
    expect(removeQuoteFromDraft(draft, '> same')).toEqual({ nextDraft: '> same\n\nmy note', removed: true })
  })

  it('never cuts a longer quote that merely starts with the removed one', () => {
    const d1 = composeDraftWithQuote('', '> alpha\n> beta')
    const d2 = composeDraftWithQuote(d1, '> alpha')
    expect(findExactBlockOccurrences(d2, '> alpha')).toEqual([d2.lastIndexOf('> alpha')])
    expect(removeQuoteFromDraft(d2, '> alpha')).toEqual({ nextDraft: '> alpha\n> beta\n\n', removed: true })
    // Once the short quote is gone it is "not found" — the long block is safe.
    expect(removeQuoteFromDraft('> alpha\n> beta\n\n', '> alpha')).toEqual({
      nextDraft: '> alpha\n> beta\n\n',
      removed: false
    })
  })

  it('targets occurrences from the end so duplicate quotes map to the right copy', () => {
    const draft = '> dup\n\nbetween\n\n> dup\n\n'
    expect(removeQuoteFromDraft(draft, '> dup', 0).nextDraft).toBe('> dup\n\nbetween')
    expect(removeQuoteFromDraft(draft, '> dup', 1).nextDraft).toBe('between\n\n> dup\n\n')
    expect(removeQuoteFromDraft(draft, '> dup', 2).removed).toBe(false)
  })

  it('reports removed=false when quote is no longer in draft', () => {
    expect(removeQuoteFromDraft('completely different text', '> Point A')).toEqual({
      nextDraft: 'completely different text',
      removed: false
    })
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
