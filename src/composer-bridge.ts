import { host } from '@hermes/plugin-sdk'

import { composeDraftParts, removeQuoteFromDraft } from './format'

export interface InsertQuoteResult {
  readonly ok: boolean
  /** The quote exactly as the host now holds it (post-paint readback); null on failure. */
  readonly trackedBlock: string | null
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
 * Append a formatted quote to ONE session's composer through the id-addressed
 * `host.composer.getDraft`/`setDraft` pair.
 *
 * Why not `insertText`: Desktop maps a session id to a routing target
 * (`'main'` / `tile:<id>`) synchronously but delivers the insert one task
 * later, and the surface claims it by target — so a primary composer that
 * switched sessions in between would receive it. Draft read/write requests
 * are dispatched synchronously and claimed only by a surface that owns the
 * session id at that instant, and both paths repaint through the same
 * `paintDraft`, so nothing is lost by using them.
 *
 * The host hydrates `@kind:value` / `/command` tokens while painting, so the
 * block is re-read afterwards and tracked in its canonical form; removal and
 * reconciliation then match what the composer really holds.
 */
export async function insertQuoteIntoComposer(
  composerAddress: string,
  formattedBlock: string
): Promise<InsertQuoteResult> {
  const composer = host.composer
  const block = formattedBlock.trim()
  if (!composer || !block || typeof composer.getDraft !== 'function' || typeof composer.setDraft !== 'function') {
    return { ok: false, trackedBlock: null }
  }

  try {
    const current = await composer.getDraft(composerAddress)
    if (current === null) {
      return { ok: false, trackedBlock: null }
    }

    const { prefix, draft } = composeDraftParts(current, block)
    const wrote = await composer.setDraft(composerAddress, draft)
    if (!wrote) {
      return { ok: false, trackedBlock: null }
    }

    let trackedBlock = block
    try {
      const readback = await composer.getDraft(composerAddress)
      if (readback !== null && readback !== draft && readback.startsWith(prefix)) {
        const canonical = readback.slice(prefix.length).trim()
        if (canonical) trackedBlock = canonical
      }
    } catch {
      // The write was acknowledged; keep tracking the pre-paint text.
    }

    composer.focus?.(composerAddress)
    return { ok: true, trackedBlock }
  } catch {
    return { ok: false, trackedBlock: null }
  }
}

/**
 * Remove one paragraph-bounded occurrence of `formattedBlock` (counted from the
 * end, see `removeQuoteFromDraft`) from the target session's live draft.
 * Never mutates edited user lines.
 */
export async function removeQuoteFromComposer(
  composerAddress: string | null,
  formattedBlock: string,
  fromEnd = 0
): Promise<RemoveQuoteOutcome> {
  const composer = host.composer
  if (!composer || typeof composer.getDraft !== 'function' || typeof composer.setDraft !== 'function') {
    return 'failed'
  }

  const targetAddress = composerAddress ?? null
  try {
    const current = await composer.getDraft(targetAddress)
    if (current === null) return 'failed'

    const { nextDraft, removed } = removeQuoteFromDraft(current, formattedBlock, fromEnd)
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
 * insertion order, touching only exact, paragraph-bounded intact occurrences.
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
