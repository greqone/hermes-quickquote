import { haptic, writeClipboardText } from '@hermes/plugin-sdk'

import {
  appendQuoteToComposer,
  enqueueComposerOp,
  focusComposer,
  readComposerDraft,
  writeComposerDraft
} from './composer-bridge'
import {
  formatQuoteBlock,
  preserveBareRefPunctuation,
  removeSpan,
  removeSpanWithEdit,
  shiftThroughEdit
} from './format'
import { captureValidSelection, type CapturedSelection } from './selection'
import {
  $activeSelection,
  $quotesBySession,
  $settings,
  bindSelectionOwner,
  clearRememberedSelection,
  clearSessionQuotes,
  commitTrackedDraft,
  composerAddressFromStripKey,
  currentEditSeq,
  FRESH_SESSION_KEY,
  getPluginGeneration,
  getRecentCapturedSelection,
  isStripKeyAmbiguous,
  normalizeSessionKey,
  type QuotedEntry,
  recordQuoteForSession,
  type ResolvedQuoteDestination,
  resolveDestinationForSelection,
  syncTrackedQuotes
} from './state'

function resolveActionSelection(explicit?: CapturedSelection | null): CapturedSelection | null {
  if (explicit) return explicit
  const active = $activeSelection.get()
  if (active) return active
  if (typeof window !== 'undefined') {
    const live = bindSelectionOwner(captureValidSelection(window.getSelection(), $settings.get().sources))
    if (live) return live
  }
  return getRecentCapturedSelection()
}

/**
 * The destination a bound selection may be written to: the composer that owned
 * its thread at capture time, still owning it now, and mounted exactly once.
 */
function quotableDestination(selection: CapturedSelection): ResolvedQuoteDestination | null {
  if (!selection.ownerKey) return null
  const dest = resolveDestinationForSelection(selection)
  if (!dest || dest.ambiguous || dest.stripKey !== selection.ownerKey) return null
  return dest
}

/**
 * Quote either the supplied selection snapshot, the active stored selection,
 * a live inspection of `window.getSelection()`, or the short-lived command
 * palette snapshot. Serialized per target session and guarded by plugin
 * generation so stale async completions never mutate newer state.
 */
export async function quoteSelection(explicit?: CapturedSelection | null): Promise<boolean> {
  const gen = getPluginGeneration()
  const settings = $settings.get()
  const selection = resolveActionSelection(explicit)

  if (!selection) {
    return false
  }

  const formattedBlock = formatQuoteBlock(selection.text, {
    style: settings.style,
    isCode: selection.isCode,
    codeLanguage: selection.codeLanguage,
    wrapCodeBlocks: settings.wrapCodeBlocks,
    maxChars: settings.maxChars
  })

  if (!formattedBlock) {
    return false
  }

  if (!quotableDestination(selection)) {
    return false
  }

  const ownerKey = selection.ownerKey as string

  return enqueueComposerOp(ownerKey, async () => {
    if (gen !== getPluginGeneration()) {
      return false
    }

    // Re-resolve right before writing: the queue may have waited on an earlier
    // operation while the user switched the composer to another chat.
    const dest = quotableDestination(selection)
    if (!dest) {
      return false
    }

    const seq = currentEditSeq()
    const result = await appendQuoteToComposer(dest.composerAddress, formattedBlock, (before) => {
      if (gen === getPluginGeneration()) {
        syncTrackedQuotes(dest.stripKey, before, seq)
      }
    })
    if (!result || gen !== getPluginGeneration()) {
      return false
    }

    // The quote is in the draft either way; it is tracked (removable from the
    // strip) only when its exact position in the painted draft is known.
    if (result.span) {
      recordQuoteForSession(dest.stripKey, {
        rawText: selection.text,
        isCode: selection.isCode,
        codeLanguage: selection.codeLanguage,
        before: result.before,
        after: result.after,
        span: result.span,
        seq,
        beforeSynced: true
      })
    } else {
      syncTrackedQuotes(dest.stripKey, result.after, seq)
    }

    clearRememberedSelection()

    // Only clear active UI selection if the user hasn't already started a new selection.
    const currentActive = $activeSelection.get()
    if (!currentActive || currentActive.selectionKey === selection.selectionKey) {
      $activeSelection.set(null)
    }

    if (typeof window !== 'undefined') {
      try {
        const liveSel = window.getSelection()
        if (liveSel && liveSel.toString() === selection.text) {
          liveSel.removeAllRanges()
        }
      } catch {
        // Ignore selection clear failures in restricted contexts.
      }
    }

    try {
      haptic?.('selection')
    } catch {
      // Haptics are optional.
    }

    return true
  })
}

/**
 * Copy the active selection as a formatted quote block via the SDK clipboard helper.
 */
export async function copySelectionAsQuote(explicit?: CapturedSelection | null): Promise<boolean> {
  const gen = getPluginGeneration()
  const settings = $settings.get()
  const selection = resolveActionSelection(explicit)

  if (!selection) {
    return false
  }

  const formattedBlock = formatQuoteBlock(selection.text, {
    style: settings.style,
    isCode: selection.isCode,
    codeLanguage: selection.codeLanguage,
    wrapCodeBlocks: settings.wrapCodeBlocks,
    maxChars: settings.maxChars
  })

  if (!formattedBlock) {
    return false
  }

  try {
    await writeClipboardText(formattedBlock)
    if (gen !== getPluginGeneration()) {
      return false
    }
    try {
      haptic?.('selection')
    } catch {
      // Haptics are optional.
    }
    return true
  } catch {
    return false
  }
}

function tapHaptic(): void {
  try {
    haptic?.('tap')
  } catch {
    // Haptics are optional.
  }
}

function stripKeyOf(stripKeyOrSessionId: string | null): string {
  return stripKeyOrSessionId === FRESH_SESSION_KEY ? FRESH_SESSION_KEY : normalizeSessionKey(stripKeyOrSessionId)
}

/**
 * Remove one tracked quote from its session's draft.
 *
 * The quote is located by the position it has been followed to since it was
 * inserted (never by searching for its text), so identical text the user typed
 * or a line inside another quote can never be deleted. If its exact position
 * is lost (the user edited it), the strip entry is dropped and the draft is
 * left untouched.
 */
export async function removeTrackedQuote(
  stripKeyOrSessionId: string | null,
  entry: QuotedEntry,
  composerAddress?: string | null
): Promise<boolean> {
  const gen = getPluginGeneration()
  const key = stripKeyOf(stripKeyOrSessionId)
  const address = composerAddress ?? composerAddressFromStripKey(key)

  return enqueueComposerOp(key, async () => {
    if (gen !== getPluginGeneration() || isStripKeyAmbiguous(key)) return false

    const seq = currentEditSeq()
    const draft = await readComposerDraft(address)
    if (draft === null || gen !== getPluginGeneration()) return false

    const survivors = syncTrackedQuotes(key, draft, seq)
    const target = survivors.find((item) => item.id === entry.id)
    if (!target) return true // Already gone from the draft; the strip just caught up.

    const { text, edit } = removeSpanWithEdit(draft, target.start, target.formattedBlock.length)
    const safe = preserveBareRefPunctuation(text)
    if (!safe.lossless) return false

    const after = await writeComposerDraft(address, safe.text)
    if (after === null || gen !== getPluginGeneration()) return false

    // The plugin made this edit, so the other quotes are shifted through it
    // exactly (no re-diffing: identical neighbouring quotes stay unambiguous).
    const rest = survivors.filter((item) => item.id !== entry.id)
    const shifted = shiftThroughEdit(
      rest.map((item) => ({ start: item.start, block: item.formattedBlock })),
      edit
    )
    commitTrackedDraft(
      key,
      text,
      rest.flatMap((item, i) => {
        const start = shifted[i]
        return start === null || start === undefined ? [] : [{ ...item, start }]
      }),
      after,
      seq
    )
    focusComposer(address)
    tapHaptic()
    return true
  })
}

/** Remove every tracked quote of a session from its draft (by position, see `removeTrackedQuote`). */
export async function clearTrackedQuotes(
  stripKeyOrSessionId: string | null,
  composerAddress?: string | null
): Promise<boolean> {
  const gen = getPluginGeneration()
  const key = stripKeyOf(stripKeyOrSessionId)
  const address = composerAddress ?? composerAddressFromStripKey(key)

  return enqueueComposerOp(key, async () => {
    if (gen !== getPluginGeneration() || isStripKeyAmbiguous(key)) return false
    if (($quotesBySession.get()[key] ?? []).length === 0) return false

    const seq = currentEditSeq()
    const draft = await readComposerDraft(address)
    if (draft === null || gen !== getPluginGeneration()) return false

    const survivors = syncTrackedQuotes(key, draft, seq)
    if (survivors.length === 0) return true

    // Back to front, so earlier offsets stay valid while later spans go.
    let next = draft
    for (const item of [...survivors].sort((x, y) => y.start - x.start)) {
      next = removeSpan(next, item.start, item.formattedBlock.length)
    }

    const safe = preserveBareRefPunctuation(next)
    if (!safe.lossless) return false

    const after = await writeComposerDraft(address, safe.text)
    if (after === null || gen !== getPluginGeneration()) return false

    clearSessionQuotes(key)
    focusComposer(address)
    tapHaptic()
    return true
  })
}

/**
 * Reconcile tracked quotes against the live composer draft for `stripKey`.
 */
export async function syncSessionQuotesWithDraft(
  stripKeyOrSessionId: string | null,
  composerAddress?: string | null
): Promise<void> {
  const gen = getPluginGeneration()
  const key = stripKeyOf(stripKeyOrSessionId)

  const existing = $quotesBySession.get()[key]
  if (!existing || existing.length === 0) {
    return
  }

  const address = composerAddress ?? composerAddressFromStripKey(key)

  await enqueueComposerOp(key, async () => {
    // Two composers answering for one session: the read could come from the
    // other one, so never reconcile from it.
    if (gen !== getPluginGeneration() || isStripKeyAmbiguous(key)) return
    const current = $quotesBySession.get()[key]
    if (!current || current.length === 0) return

    const seq = currentEditSeq()
    const draft = await readComposerDraft(address)
    if (draft === null || gen !== getPluginGeneration()) return
    syncTrackedQuotes(key, draft, seq)
  })
}

/**
 * Reconcile all tracked sessions (e.g. after a send/queue/steer event or manual edit).
 */
export async function syncAllTrackedSessions(): Promise<void> {
  const keys = Object.keys($quotesBySession.get())
  if (keys.length === 0) return

  await Promise.all(keys.map((key) => syncSessionQuotesWithDraft(key, composerAddressFromStripKey(key))))
}
