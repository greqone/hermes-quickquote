import { haptic, host, writeClipboardText } from '@hermes/plugin-sdk'

import {
  clearQuotesFromComposer,
  enqueueComposerOp,
  insertQuoteIntoComposer,
  removeQuoteFromComposer
} from './composer-bridge'
import { formatQuoteBlock } from './format'
import { captureValidSelection, type CapturedSelection } from './selection'
import {
  $activeSelection,
  $quotesBySession,
  $settings,
  clearRememberedSelection,
  clearSessionQuotes,
  composerAddressFromStripKey,
  dropQuoteEntry,
  FRESH_SESSION_KEY,
  getPluginGeneration,
  getRecentCapturedSelection,
  normalizeSessionKey,
  pruneQuotesNotInDraft,
  type QuotedEntry,
  recordQuoteForSession,
  resolveDestinationForSelection
} from './state'

function resolveActionSelection(explicit?: CapturedSelection | null): CapturedSelection | null {
  if (explicit) return explicit
  const active = $activeSelection.get()
  if (active) return active
  if (typeof window !== 'undefined') {
    const live = captureValidSelection(window.getSelection(), $settings.get().sources)
    if (live) return live
  }
  return getRecentCapturedSelection()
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

  const dest = resolveDestinationForSelection(selection)
  // Fail closed when the same session is mounted in multiple visible surfaces
  // simultaneously so we never write into an unintended composer instance.
  if (dest.ambiguous) {
    return false
  }

  return enqueueComposerOp(dest.stripKey, async () => {
    if (gen !== getPluginGeneration()) {
      return false
    }

    const result = await insertQuoteIntoComposer(dest.composerAddress, formattedBlock)
    if (!result.ok || gen !== getPluginGeneration()) {
      return false
    }

    recordQuoteForSession(dest.stripKey, {
      rawText: selection.text,
      formattedBlock,
      isCode: selection.isCode,
      codeLanguage: selection.codeLanguage
    })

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

/**
 * Remove a single tracked quote entry from the session's live draft (exact
 * occurrence by index, never touching user-edited lines) and drop it from the
 * strip only after host ACK (or when already absent from the draft).
 */
export async function removeTrackedQuote(
  stripKeyOrSessionId: string | null,
  entry: QuotedEntry,
  composerAddress?: string | null
): Promise<boolean> {
  const gen = getPluginGeneration()
  const key =
    stripKeyOrSessionId === FRESH_SESSION_KEY
      ? FRESH_SESSION_KEY
      : normalizeSessionKey(stripKeyOrSessionId)
  const address = composerAddress ?? composerAddressFromStripKey(key)

  return enqueueComposerOp(key, async () => {
    if (gen !== getPluginGeneration()) return false

    const list = $quotesBySession.get()[key] ?? []
    const entryIndex = list.findIndex((item) => item.id === entry.id)
    if (entryIndex === -1) return false

    // Compute exact 0-based occurrence index among tracked entries with identical formattedBlock.
    let occurrenceIndex = 0
    for (let i = 0; i < entryIndex; i += 1) {
      if (list[i]?.formattedBlock === entry.formattedBlock) {
        occurrenceIndex += 1
      }
    }

    const outcome = await removeQuoteFromComposer(address, entry.formattedBlock, occurrenceIndex)
    if (gen !== getPluginGeneration()) return false

    if (outcome === 'failed') {
      return false
    }

    dropQuoteEntry(key, entry.id)
    if (outcome === 'removed') {
      try {
        haptic?.('tap')
      } catch {
        // Ignore optional haptics.
      }
    }
    return true
  })
}

/**
 * Remove every tracked quote for a session from its live draft and clear the
 * strip only after ACK (or when already absent from the draft).
 */
export async function clearTrackedQuotes(
  stripKeyOrSessionId: string | null,
  composerAddress?: string | null
): Promise<boolean> {
  const gen = getPluginGeneration()
  const key =
    stripKeyOrSessionId === FRESH_SESSION_KEY
      ? FRESH_SESSION_KEY
      : normalizeSessionKey(stripKeyOrSessionId)
  const address = composerAddress ?? composerAddressFromStripKey(key)

  return enqueueComposerOp(key, async () => {
    if (gen !== getPluginGeneration()) return false

    const existing = $quotesBySession.get()[key] ?? []
    if (existing.length === 0) return false

    const outcome = await clearQuotesFromComposer(
      address,
      existing.map((entry) => entry.formattedBlock)
    )
    if (gen !== getPluginGeneration()) return false

    if (outcome === 'failed') {
      return false
    }

    clearSessionQuotes(key)
    if (outcome === 'removed') {
      try {
        haptic?.('tap')
      } catch {
        // Ignore optional haptics.
      }
    }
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
  const key =
    stripKeyOrSessionId === FRESH_SESSION_KEY
      ? FRESH_SESSION_KEY
      : normalizeSessionKey(stripKeyOrSessionId)

  const existing = $quotesBySession.get()[key]
  if (!existing || existing.length === 0) {
    return
  }

  const getDraft = host.composer?.getDraft
  if (typeof getDraft !== 'function') {
    return
  }

  const address = composerAddress ?? composerAddressFromStripKey(key)

  await enqueueComposerOp(key, async () => {
    if (gen !== getPluginGeneration()) return
    const current = $quotesBySession.get()[key]
    if (!current || current.length === 0) return

    try {
      const draft = await getDraft(address)
      if (gen !== getPluginGeneration()) return
      if (draft === null) {
        return
      }
      pruneQuotesNotInDraft(key, draft)
    } catch {
      // Keep current UI state on transient bus errors.
    }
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
