import { beforeEach, describe, expect, it } from 'vitest'

import {
  appendQuoteToComposer,
  enqueueComposerOp,
  readComposerDraft,
  writeComposerDraft
} from '../src/composer-bridge'
import { __mockComposer } from './mocks/hermes-sdk'

describe('composer-bridge', () => {
  beforeEach(() => {
    __mockComposer.reset()
  })

  it('appends through the id-addressed draft pair, never the target-routed insert bus', async () => {
    const res = await appendQuoteToComposer('sess-1', '> Hello from assistant')
    expect(res).toEqual({
      before: '',
      after: '> Hello from assistant\n\n',
      span: { start: 0, block: '> Hello from assistant' }
    })
    expect(__mockComposer.insertText).not.toHaveBeenCalled()
    expect(__mockComposer.setDraft).toHaveBeenCalledWith('sess-1', '> Hello from assistant\n\n')
    expect(__mockComposer.focus).toHaveBeenCalledWith('sess-1')
  })

  it('appends below existing draft content with a blank-line separator', async () => {
    __mockComposer.drafts.set('sess-1', 'Existing note')
    const res = await appendQuoteToComposer('sess-1', '> Excerpt')
    expect(res?.span).toEqual({ start: 15, block: '> Excerpt' })
    expect(__mockComposer.drafts.get('sess-1')).toBe('Existing note\n\n> Excerpt\n\n')
  })

  it('tracks the block as painted even when hydration also rewrites the existing draft', async () => {
    __mockComposer.drafts.set('sess-1', 'See @file:existing.md')
    // Desktop hydrates every `@file:x` it paints and reads it back fenced.
    __mockComposer.setDraft.mockImplementationOnce(async (id: string | null, text: string) => {
      __mockComposer.drafts.set(id ?? '', text.replace(/@file:([\w.]+)/g, '@file:`$1`'))
      return true
    })
    const res = await appendQuoteToComposer('sess-1', '> See @file:notes.md')
    expect(res?.after).toBe('See @file:`existing.md`\n\n> See @file:`notes.md`\n\n')
    expect(res?.span).toEqual({ start: 25, block: '> See @file:`notes.md`' })
  })

  it('reports an untrackable span (null) instead of guessing when the painted draft does not end with the quote', async () => {
    __mockComposer.setDraft.mockImplementationOnce(async (id: string | null) => {
      __mockComposer.drafts.set(id ?? '', 'something else entirely')
      return true
    })
    const res = await appendQuoteToComposer('sess-1', '> lost in paint')
    expect(res?.span).toBeNull()
  })

  it('fails closed when no composer answers for the session', async () => {
    __mockComposer.getDraft.mockResolvedValueOnce(null)
    expect(await appendQuoteToComposer('gone', '> lost')).toBeNull()
    expect(__mockComposer.setDraft).not.toHaveBeenCalled()
  })

  it('fails closed when the host rejects the write', async () => {
    __mockComposer.setDraft.mockResolvedValueOnce(false)
    expect(await appendQuoteToComposer('sess-1', '> nope')).toBeNull()
    expect(__mockComposer.focus).not.toHaveBeenCalled()
  })

  it('reads and writes drafts, returning the painted readback', async () => {
    __mockComposer.drafts.set('sess-1', 'abc')
    expect(await readComposerDraft('sess-1')).toBe('abc')
    expect(await writeComposerDraft('sess-1', 'xyz')).toBe('xyz')
    __mockComposer.setDraft.mockResolvedValueOnce(false)
    expect(await writeComposerDraft('sess-1', 'rejected')).toBeNull()
  })

  it('serializes operations per key and never poisons the queue after a failure', async () => {
    const order: string[] = []
    const a = enqueueComposerOp('k', async () => {
      await Promise.resolve()
      order.push('a')
      throw new Error('boom')
    })
    const b = enqueueComposerOp('k', async () => {
      order.push('b')
      return 2
    })
    await expect(a).rejects.toThrow('boom')
    await expect(b).resolves.toBe(2)
    expect(order).toEqual(['a', 'b'])
  })
})
