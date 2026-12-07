import { host } from '@hermes/plugin-sdk'

import { composeDraftWithQuote, hasComposerChipToken, removeQuoteFromDraft } from './format'

export interface InsertQuoteResult {
  readonly ok: boolean
  readonly method: 'insertText' | 'setDraft' | 'none'
}

export type RemoveQuoteOutcome = 'removed' | 'not_found' | 'failed'

const sessionQueues = new Map<string, Promise<void>>()

/**
 * Serialize async composer mutations per session key so rapid clicks or
 * concurrent remove/insert calls never compute writes from the same stale snapshot.
 */
export function enqueueComposerOp<T>(queueKey: string, task: () => Promise<T>): Promise<T> {
  const prev = sessionQueues.get(queueKey) ?? Promise.resolve()
  let resultPromise: Promise<T>

  const next = prev
    .catch(() => {
      // Never poison the queue after a failed prior task.
    })
    .then(task)

  resultPromise = next

  const cleanup = next
    .then(
      () => undefined,
      () => undefined
    )
    .finally(() => {
      if (sessionQueues.get(queueKey) === cleanup) {
        sessionQueues.delete(queueKey)
      }
    })

  sessionQueues.set(queueKey, cleanup)
  return resultPromise
}

/**
 * Insert a formatted quote block into the target session's composer using the
 * official `host.composer` SDK surface.
 *
 * Strategy:
 *  1. Prefer atomic `insertText(targetAddress, block, { mode: 'block' })`:
 *     avoids `getDraft -> setDraft` races and does not re-hydrate `@`/`/` tokens
 *     into composer chips.
 *     When the draft after ACK ends cleanly with `block` and contains no `@`/`/`
 *     chip tokens, appends `\n\n` so the caret lands on a fresh line below.
 *  2. Fall back to `getDraft` + `composeDraftWithQuote` + `setDraft` + `focus`
 *     only if `insertText` is unavailable or returned false.
 */
export async function insertQuoteIntoComposer(
  composerAddress: string | null,
  formattedBlock: string
): Promise<InsertQuoteResult> {
  const composer = host.composer
  const trimmedBlock = formattedBlock.trim()
  if (!composer || !trimmedBlock) {
    return { ok: false, method: 'none' }
  }

  const targetAddress = composerAddress ?? null

  if (typeof composer.insertText === 'function') {
    try {
      const inserted = await composer.insertText(targetAddress, trimmedBlock, { mode: 'block' })
      if (inserted) {
        // Place caret on a clean blank line beneath the quote when safe to do so
        // (exact suffix match and no `@`/`/` tokens that `setDraft` would hydrate into chips).
        if (typeof composer.getDraft === 'function' && typeof composer.setDraft === 'function') {
          try {
            const live = await composer.getDraft(targetAddress)
            if (live !== null && live.endsWith(trimmedBlock) && !hasComposerChipToken(live)) {
              await composer.setDraft(targetAddress, `${live}\n\n`)
            }
          } catch {
            // Quote is already safely inserted via `insertText`.
          }
        }
        composer.focus?.(targetAddress)
        return { ok: true, method: 'insertText' }
      }
    } catch {
      // Fall through to `setDraft` fallback below.
    }
  }

  if (typeof composer.getDraft === 'function' && typeof composer.setDraft === 'function') {
    try {
      const current = await composer.getDraft(targetAddress)
      if (current !== null) {
        const nextDraft = composeDraftWithQuote(current, trimmedBlock)
        const wrote = await composer.setDraft(targetAddress, nextDraft)
        if (wrote) {
          composer.focus?.(targetAddress)
          return { ok: true, method: 'setDraft' }
        }
      }
    } catch {
      return { ok: false, method: 'none' }
    }
  }

  return { ok: false, method: 'none' }
}

/**
 * Remove a specific exact, line-bounded occurrence of `formattedBlock` from
 * the target session's live draft. Never mutates edited user lines.
 */
export async function removeQuoteFromComposer(
  composerAddress: string | null,
  formattedBlock: string,
  occurrenceIndex?: number
): Promise<RemoveQuoteOutcome> {
  const composer = host.composer
  if (!composer || typeof composer.getDraft !== 'function' || typeof composer.setDraft !== 'function') {
    return 'failed'
  }

  const targetAddress = composerAddress ?? null
  try {
    const current = await composer.getDraft(targetAddress)
    if (current === null) return 'failed'

    const { nextDraft, removed } = removeQuoteFromDraft(current, formattedBlock, occurrenceIndex)
    if (!removed) return 'not_found'

    const ok = await composer.setDraft(targetAddress, nextDraft)
    if (!ok) return 'failed'

    composer.focus?.(targetAddress)
    return 'removed'
  } catch {
    return 'failed'
  }
}

/**
 * Remove all given quote blocks from the target session's live draft in reverse
 * insertion order, touching only exact, line-bounded intact occurrences.
 */
export async function clearQuotesFromComposer(
  composerAddress: string | null,
  formattedBlocks: readonly string[]
): Promise<RemoveQuoteOutcome> {
  const composer = host.composer
  if (
    !composer ||
    formattedBlocks.length === 0 ||
    typeof composer.getDraft !== 'function' ||
    typeof composer.setDraft !== 'function'
  ) {
    return 'failed'
  }

  const targetAddress = composerAddress ?? null
  try {
    const current = await composer.getDraft(targetAddress)
    if (current === null) return 'failed'

    let working = current
    let anyRemoved = false
    for (let i = formattedBlocks.length - 1; i >= 0; i -= 1) {
      const block = formattedBlocks[i]
      if (!block) continue
      const res = removeQuoteFromDraft(working, block)
      if (res.removed) {
        working = res.nextDraft
        anyRemoved = true
      }
    }

    if (!anyRemoved) return 'not_found'
    const ok = await composer.setDraft(targetAddress, working)
    if (!ok) return 'failed'

    composer.focus?.(targetAddress)
    return 'removed'
  } catch {
    return 'failed'
  }
}
