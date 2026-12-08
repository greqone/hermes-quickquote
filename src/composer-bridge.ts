import { host } from '@hermes/plugin-sdk'

import {
  composeDraftWithQuote,
  hasTerminalSelectionDirective,
  locateAppendedBlock,
  preserveBareRefPunctuation,
  type TrackedSpan
} from './format'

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
 * All composer I/O goes through the id-addressed `host.composer.getDraft` /
 * `setDraft` pair, never `insertText`.
 *
 * Desktop maps a session id to a routing target (`'main'` / `tile:<id>`)
 * synchronously but delivers `insertText` one task later, and the surface
 * claims it by target — a primary composer that switched sessions in between
 * would receive it. Draft read/write requests are dispatched synchronously and
 * claimed only by a surface that owns the session id at that instant; both
 * paths repaint through the same `paintDraft`.
 */

/** The live draft of one session's composer, or null when no surface answers. */
export async function readComposerDraft(address: string): Promise<string | null> {
  const getDraft = host.composer?.getDraft
  if (typeof getDraft !== 'function') return null
  try {
    return await getDraft(address)
  } catch {
    return null
  }
}

/**
 * Replace one session's draft. Returns the draft exactly as the composer holds
 * it after painting (`@kind:value` / `/command` tokens hydrate into chips and
 * may read back fenced), or null when the host rejected the write.
 */
export async function writeComposerDraft(address: string, text: string): Promise<string | null> {
  const composer = host.composer
  if (!composer || typeof composer.setDraft !== 'function') return null
  try {
    if (!(await composer.setDraft(address, text))) return null
  } catch {
    return null
  }
  const readback = await readComposerDraft(address)
  return readback ?? text
}

/** Return the caret to a composer after a plugin action. */
export function focusComposer(address: string): void {
  try {
    host.composer?.focus?.(address)
  } catch {
    // Focus is best-effort.
  }
}

export interface AppendQuoteResult {
  /** Draft the quote was appended to (as read before writing). */
  readonly before: string
  /** Draft after the host painted it. */
  readonly after: string
  /** Where the quote sits in `after`, or null if it cannot be located exactly (then it is not tracked). */
  readonly span: TrackedSpan | null
}

/** Append a formatted quote as its own paragraph to one session's composer. */
export async function appendQuoteToComposer(
  address: string,
  formattedBlock: string,
  onBeforeWrite?: (before: string) => void
): Promise<AppendQuoteResult | null> {
  const block = formattedBlock.trim()
  if (!block) return null

  const before = await readComposerDraft(address)
  if (before === null) return null

  // Whole-draft setDraft hydrates bare Desktop references and strips trailing
  // punctuation from unfenced values; preserve punctuation explicitly on both
  // the existing draft and the new quote, and fail closed rather than paint a
  // corrupted reference that cannot round-trip.
  const safeBefore = preserveBareRefPunctuation(before)
  if (!safeBefore.lossless) return null

  const safeBlock = preserveBareRefPunctuation(block)
  if (!safeBlock.lossless) return null

  // Desktop's `freezeComposerTransportPayload` scans the entire draft (including
  // blockquotes) for `@terminal:` directives. Introducing one from a literal
  // excerpt would either block send/queue/steer (missing label) or splice in
  // unrelated terminal output (colliding label). Existing `@terminal:` chips in
  // `before` stay untouched.
  if (hasTerminalSelectionDirective(block) || hasTerminalSelectionDirective(safeBlock.text)) return null

  onBeforeWrite?.(before)

  const after = await writeComposerDraft(address, composeDraftWithQuote(safeBefore.text, safeBlock.text))
  if (after === null) return null

  focusComposer(address)
  return { before, after, span: locateAppendedBlock(after, safeBlock.text) }
}
