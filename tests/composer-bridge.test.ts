import { beforeEach, describe, expect, it } from 'vitest'

import {
  clearQuotesFromComposer,
  enqueueComposerOp,
  insertQuoteIntoComposer,
  removeQuoteFromComposer
} from '../src/composer-bridge'
import { __mockComposer } from './mocks/hermes-sdk'

describe('composer-bridge', () => {
  beforeEach(() => {
    __mockComposer.reset()
  })

  it('appends through the id-addressed draft pair, never the target-routed insert bus', async () => {
    const res = await insertQuoteIntoComposer('sess-1', '> Hello from assistant')
    expect(res).toEqual({ ok: true, trackedBlock: '> Hello from assistant' })
    expect(__mockComposer.insertText).not.toHaveBeenCalled()
    expect(__mockComposer.getDraft).toHaveBeenCalledWith('sess-1')
    expect(__mockComposer.setDraft).toHaveBeenCalledWith('sess-1', '> Hello from assistant\n\n')
    expect(__mockComposer.drafts.get('sess-1')).toBe('> Hello from assistant\n\n')
    expect(__mockComposer.focus).toHaveBeenCalledWith('sess-1')
  })

  it('appends below existing draft content with a blank-line separator', async () => {
    __mockComposer.drafts.set('sess-1', 'Existing note')
    const res = await insertQuoteIntoComposer('sess-1', '> Excerpt')
    expect(res.ok).toBe(true)
    expect(__mockComposer.drafts.get('sess-1')).toBe('Existing note\n\n> Excerpt\n\n')
  })

  it('tracks the canonical block the host painted (reference chips re-read as quoted refs)', async () => {
    __mockComposer.drafts.set('sess-1', 'see @file:`src/a.ts`')
    // Desktop hydrates `@file:notes.md` into a chip and reads it back fenced.
    __mockComposer.setDraft.mockImplementationOnce(async (id: string | null, text: string) => {
      __mockComposer.drafts.set(id ?? '', text.replace('@file:notes.md', '@file:`notes.md`'))
      return true
    })
    const res = await insertQuoteIntoComposer('sess-1', '> See @file:notes.md')
    expect(res).toEqual({ ok: true, trackedBlock: '> See @file:`notes.md`' })
    expect(__mockComposer.drafts.get('sess-1')).toBe('see @file:`src/a.ts`\n\n> See @file:`notes.md`\n\n')

    // …so Remove finds exactly what the composer holds.
    expect(await removeQuoteFromComposer('sess-1', res.trackedBlock!)).toBe('removed')
    expect(__mockComposer.drafts.get('sess-1')).toBe('see @file:`src/a.ts`')
  })

  it('fails closed when no composer answers for the session', async () => {
    __mockComposer.getDraft.mockResolvedValueOnce(null)
    expect(await insertQuoteIntoComposer('gone', '> lost')).toEqual({ ok: false, trackedBlock: null })
    expect(__mockComposer.setDraft).not.toHaveBeenCalled()
  })

  it('fails closed when the host rejects the write', async () => {
    __mockComposer.setDraft.mockResolvedValueOnce(false)
    expect(await insertQuoteIntoComposer('sess-1', '> nope')).toEqual({ ok: false, trackedBlock: null })
    expect(__mockComposer.focus).not.toHaveBeenCalled()
  })

  it('removes a single quote from the live draft and ACKs "removed"', async () => {
    __mockComposer.drafts.set('sess-1', '> First\n\n> Second\n\nMy reply')
    expect(await removeQuoteFromComposer('sess-1', '> Second')).toBe('removed')
    expect(__mockComposer.drafts.get('sess-1')).toBe('> First\n\nMy reply')
  })

  it('reports "not_found" for a quote the user already deleted, without writing', async () => {
    __mockComposer.drafts.set('sess-1', 'Only my words')
    expect(await removeQuoteFromComposer('sess-1', '> Gone')).toBe('not_found')
    expect(__mockComposer.setDraft).not.toHaveBeenCalled()
  })

  it('reports "failed" when the host rejects the write, so the strip keeps the entry', async () => {
    __mockComposer.drafts.set('sess-1', '> Keep me')
    __mockComposer.setDraft.mockResolvedValueOnce(false)
    expect(await removeQuoteFromComposer('sess-1', '> Keep me')).toBe('failed')
  })

  it('clears all tracked quotes while leaving user text intact', async () => {
    __mockComposer.drafts.set('sess-1', '> First\n\n> Second\n\nMy reply')
    expect(await clearQuotesFromComposer('sess-1', ['> First', '> Second'])).toBe('removed')
    expect(__mockComposer.drafts.get('sess-1')).toBe('My reply')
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
