import {
  COMPOSER_AREAS,
  type ComposerMiddleware,
  type HermesPlugin,
  icons,
  KEYBINDS_AREA,
  type KeybindContribution,
  PALETTE_AREA,
  type PaletteContribution,
  type PluginContext
} from '@hermes/plugin-sdk'

import { clearTrackedQuotes, copySelectionAsQuote, quoteSelection, syncAllTrackedSessions } from './actions'
import { ComposerQuoteSurface } from './components/ComposerQuoteStrip'
import { QuickQuoteSettingsPage } from './components/SettingsPage'
import { fallbackTranslate, LOCALE_BUNDLES, PLUGIN_ID } from './i18n'
import { captureValidSelection } from './selection'
import { DEFAULT_QUOTE_COMBO } from './shortcut'
import {
  $activeSelection,
  $settings,
  bindSelectionOwner,
  clearRememberedSelection,
  ensurePopoverHostForSelection,
  hasAnyTrackedQuotes,
  initStorage,
  rememberCapturedSelection,
  resetAllState,
  resolveFocusedDestination
} from './state'

export const KEYBIND_QUOTE_ID = 'quickquote.quoteSelection'
const SELECTION_SETTLE_MS = 45
const POINTER_SETTLE_MS = 15
const KEYBOARD_SETTLE_MS = 20
const DRAFT_SYNC_DEBOUNCE_MS = 160
/**
 * Safety net while quotes are tracked: a queued send clears the composer only
 * when the gateway accepts it, which no plugin event reports, so the strip
 * re-checks the drafts it tracks. Idle (no host calls) when nothing is tracked.
 */
const TRACKED_DRAFT_WATCH_MS = 1000
/** A turn just started: the composer clears right after submit, so reconcile once it has. */
const TURN_START_EVENT = 'message.start'

function registerQuickQuote(ctx: PluginContext): void {
  initStorage(ctx.storage)
  ctx.i18n?.register(LOCALE_BUNDLES)

  const translate = (key: string) => {
    if (ctx.i18n?.t) {
      const val = ctx.i18n.t(key)
      return val === key ? fallbackTranslate(key) : val
    }
    return fallbackTranslate(key)
  }

  let pointerDown = false
  let cancelSelectionTimer: (() => void) | null = null
  let cancelDraftSyncTimer: (() => void) | null = null
  let rafHandle: number | null = null

  const clearSelectionTimer = () => {
    cancelSelectionTimer?.()
    cancelSelectionTimer = null
  }

  const clearDraftSyncTimer = () => {
    cancelDraftSyncTimer?.()
    cancelDraftSyncTimer = null
  }

  const cancelPendingRaf = () => {
    if (rafHandle !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(rafHandle)
    }
    rafHandle = null
  }

  const refreshSelectionNow = () => {
    if (typeof window === 'undefined') return
    const next = bindSelectionOwner(captureValidSelection(window.getSelection(), $settings.get().sources))
    const prev = $activeSelection.get()

    if (!next) {
      if (prev !== null) $activeSelection.set(null)
      return
    }

    rememberCapturedSelection(next)

    if (prev && prev.selectionKey === next.selectionKey && prev.anchorKey === next.anchorKey) {
      return
    }

    $activeSelection.set(next)
    ensurePopoverHostForSelection()
  }

  const scheduleSelectionRefresh = (delayMs = SELECTION_SETTLE_MS) => {
    clearSelectionTimer()
    cancelSelectionTimer = ctx.setTimeout(() => {
      cancelSelectionTimer = null
      if (!pointerDown) refreshSelectionNow()
    }, delayMs)
  }

  const scheduleDraftSync = () => {
    clearDraftSyncTimer()
    cancelDraftSyncTimer = ctx.setTimeout(() => {
      cancelDraftSyncTimer = null
      void syncAllTrackedSessions()
    }, DRAFT_SYNC_DEBOUNCE_MS)
  }

  const scheduleViewportReposition = () => {
    if (!$activeSelection.get()) return
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      refreshSelectionNow()
      return
    }
    if (rafHandle !== null) return
    rafHandle = window.requestAnimationFrame(() => {
      rafHandle = null
      refreshSelectionNow()
    })
  }

  const clearFocusedQuotes = () => {
    const dest = resolveFocusedDestination()
    if (dest.ambiguous) return
    void clearTrackedQuotes(dest.stripKey, dest.composerAddress)
  }

  // Static surfaces: per-composer strip (+ elected popover host) and a passive
  // submit hook that only schedules a reconcile — it never edits or cancels a send.
  ctx.registerMany([
    {
      id: 'composer-top',
      area: COMPOSER_AREAS.top,
      order: 15,
      render: () => <ComposerQuoteSurface />
    },
    {
      id: 'submit-reconcile',
      area: COMPOSER_AREAS.middleware,
      order: 1000,
      data: {
        handler: (draft) => {
          scheduleDraftSync()
          return draft
        }
      } satisfies ComposerMiddleware
    }
  ])

  // Localized surfaces: rebuilt when the app language changes.
  const registerLabels = () => {
    const disposeMany = ctx.registerMany([
      {
        id: 'keybind-quote',
        area: KEYBINDS_AREA,
        order: 50,
        data: {
          id: KEYBIND_QUOTE_ID,
          category: 'composer',
          defaults: [DEFAULT_QUOTE_COMBO],
          label: translate('keybind.quoteSelection'),
          run: () => void quoteSelection()
        } satisfies KeybindContribution
      },
      {
        id: 'palette-quote',
        area: PALETTE_AREA,
        order: 50,
        data: {
          id: 'quickquote.quoteSelection',
          action: KEYBIND_QUOTE_ID,
          icon: icons.CornerDownLeft,
          keywords: ['quote', 'reply', 'selection', 'excerpt', 'cytuj', 'cytat', 'zaznaczenie'],
          label: translate('palette.quoteSelection'),
          run: () => void quoteSelection()
        } satisfies PaletteContribution
      },
      {
        id: 'palette-copy',
        area: PALETTE_AREA,
        order: 51,
        data: {
          id: 'quickquote.copySelection',
          icon: icons.Copy,
          keywords: ['quote', 'copy', 'clipboard', 'kopiuj', 'cytat', 'schowek'],
          label: translate('palette.copySelection'),
          run: () => void copySelectionAsQuote()
        } satisfies PaletteContribution
      },
      {
        id: 'palette-clear',
        area: PALETTE_AREA,
        order: 52,
        data: {
          id: 'quickquote.clearQuotes',
          icon: icons.Trash2,
          keywords: ['quote', 'clear', 'remove', 'wyczysc', 'usun', 'cytat'],
          label: translate('palette.clearQuotes'),
          run: clearFocusedQuotes
        } satisfies PaletteContribution
      }
    ])
    const disposePage =
      ctx.registerSettingsPage?.({
        id: 'settings',
        title: translate('settings.title'),
        icon: 'quote',
        order: 40,
        render: () => <QuickQuoteSettingsPage />
      }) ?? (() => {})
    return () => {
      disposeMany()
      disposePage()
    }
  }

  let disposeLabels = registerLabels()
  ctx.i18n?.onLocaleChange?.(() => {
    disposeLabels()
    disposeLabels = registerLabels()
  })

  if (typeof document !== 'undefined' && typeof window !== 'undefined') {
    // Reveal only after pointer release so dragging across text never flickers.
    ctx.addEventListener(document, 'pointerdown', (event: Event) => {
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest('[data-quickquote-ui]')) return
      pointerDown = true
      clearSelectionTimer()
      clearRememberedSelection()
      if ($activeSelection.get() !== null) $activeSelection.set(null)
    })

    ctx.addEventListener(window, 'pointerup', () => {
      if (!pointerDown) return
      pointerDown = false
      scheduleSelectionRefresh(POINTER_SETTLE_MS)
    })

    ctx.addEventListener(window, 'pointercancel', () => {
      pointerDown = false
    })

    // Keyboard, double/triple-click and programmatic selection updates.
    ctx.addEventListener(document, 'selectionchange', () => {
      if (pointerDown) return
      scheduleSelectionRefresh(SELECTION_SETTLE_MS)
    })

    ctx.addEventListener(document, 'keyup', (event: Event) => {
      const kb = event as KeyboardEvent
      if (kb.key === 'Escape') {
        if ($activeSelection.get() !== null) $activeSelection.set(null)
        return
      }
      if (kb.shiftKey || kb.key.startsWith('Arrow')) {
        scheduleSelectionRefresh(KEYBOARD_SETTLE_MS)
      }
    })

    // Keep the strip honest while the user edits a draft by hand.
    ctx.addEventListener(document, 'input', (event: Event) => {
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest('[contenteditable="true"], textarea')) scheduleDraftSync()
    })

    // Follow the selection while the thread scrolls / the window resizes; hide when clipped.
    ctx.addEventListener(window, 'scroll', scheduleViewportReposition, { capture: true, passive: true })
    ctx.addEventListener(window, 'resize', scheduleViewportReposition, { passive: true })
    ctx.addEventListener(window, 'blur', () => {
      pointerDown = false
    })
  }

  // A turn started (send / queue drain / steer): the composer has been cleared or changed.
  ctx.onEvent?.(TURN_START_EVENT, () => scheduleDraftSync())

  ctx.setInterval(() => {
    if (hasAnyTrackedQuotes()) void syncAllTrackedSessions()
  }, TRACKED_DRAFT_WATCH_MS)

  ctx.onDispose(() => {
    clearSelectionTimer()
    clearDraftSyncTimer()
    cancelPendingRaf()
    resetAllState()
  })
}

const plugin: HermesPlugin = {
  id: PLUGIN_ID,
  name: 'Quick Quote',
  description: 'Select any text in a reply to quote it directly into the composer.',
  defaultEnabled: true,
  register: registerQuickQuote
}

export default plugin
