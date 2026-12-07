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

  it('inserts atomically via insertText(block) and parks the caret on a fresh line', async () => {
    const res = await insertQuoteIntoComposer('sess-1', '> Hello from assistant')
    expect(res).toEqual({ ok: true, method: 'insertText' })
    expect(__mockComposer.insertText).toHaveBeenCalledWith('sess-1', '> Hello from assistant', { mode: 'block' })
    expect(__mockComposer.drafts.get('sess-1')).toBe('> Hello from assistant\n\n')
    expect(__mockComposer.focus).toHaveBeenCalledWith('sess-1')
  })

  it('appends below existing draft content with a blank-line separator', async () => {
    __mockComposer.drafts.set('sess-1', 'Existing note')
    const res = await insertQuoteIntoComposer('sess-1', '> Excerpt')
    expect(res.ok).toBe(true)
    expect(__mockComposer.drafts.get('sess-1')).toBe('Existing note\n\n> Excerpt\n\n')
  })

  it('never rewrites a draft holding @/slash chip tokens (no setDraft re-hydration)', async () => {
    __mockComposer.drafts.set('sess-1', 'see @file:src/a.ts')
    const res = await insertQuoteIntoComposer('sess-1', '> Excerpt')
    expect(res).toEqual({ ok: true, method: 'insertText' })
    expect(__mockComposer.setDraft).not.toHaveBeenCalled()
    expect(__mockComposer.drafts.get('sess-1')).toBe('see @file:src/a.ts\n\n> Excerpt')
  })

  it('falls back to getDraft + setDraft when insertText is not acknowledged', async () => {
    __mockComposer.insertText.mockResolvedValueOnce(false)
    const res = await insertQuoteIntoComposer('sess-1', '> Fallback excerpt')
    expect(res).toEqual({ ok: true, method: 'setDraft' })
    expect(__mockComposer.drafts.get('sess-1')).toBe('> Fallback excerpt\n\n')
    expect(__mockComposer.focus).toHaveBeenCalledWith('sess-1')
  })

  it('fails closed when neither verb is acknowledged', async () => {
    __mockComposer.insertText.mockResolvedValueOnce(false)
    __mockComposer.getDraft.mockResolvedValueOnce(null)
    const res = await insertQuoteIntoComposer('tile:gone', '> lost')
    expect(res).toEqual({ ok: false, method: 'none' })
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
