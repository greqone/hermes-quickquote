import { Button, cn, icons, KbdGroup, Popover, PopoverContent, PopoverTrigger, Tip, useValue } from '@hermes/plugin-sdk'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'

import { copySelectionAsQuote, quoteSelection } from '../actions'
import { useQuickQuoteI18n } from '../i18n'
import { quoteShortcutKeys } from '../shortcut'
import { $activeSelection } from '../state'
import { QuoteMarkIcon } from './QuoteMarkIcon'

const COPIED_FEEDBACK_MS = 1200

/**
 * Floating "Quote" pill anchored above (or below, near the top edge) the
 * user's selection in a reply — the ChatGPT-style affordance.
 *
 * Built on the SDK `Popover` (Radix portal → `document.body`) so it inherits
 * the app's surface, arrow, theme tokens and collision flipping without
 * importing `react-dom` or touching core DOM. Keyed by the coordinate-free
 * `selectionKey` and tracked with `updatePositionStrategy="always"`, so it
 * follows the text while the thread scrolls instead of remounting.
 */
export function QuickQuotePopover() {
  const selection = useValue($activeSelection)
  const t = useQuickQuoteI18n()
  const probeRef = useRef<HTMLSpanElement | null>(null)
  const [originOffset, setOriginOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 })
  const [copied, setCopied] = useState(false)
  const copiedTimerRef = useRef<number | null>(null)
  const mountedRef = useRef(true)
  const selectionKey = selection?.selectionKey ?? null

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // Fresh selection → fresh copy state; always drop a pending feedback timer.
  useEffect(() => {
    setCopied(false)
    return () => {
      if (copiedTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(copiedTimerRef.current)
        copiedTimerRef.current = null
      }
    }
  }, [selectionKey])

  // A transformed / backdrop-filtered ancestor becomes the containing block for
  // `position: fixed`; measure a zero-size probe to map viewport → local coords.
  useLayoutEffect(() => {
    const probe = probeRef.current
    if (!probe || !selection) return
    const rect = probe.getBoundingClientRect()
    const nextX = Math.round(rect.left)
    const nextY = Math.round(rect.top)
    setOriginOffset((prev) => (prev.x === nextX && prev.y === nextY ? prev : { x: nextX, y: nextY }))
  }, [selection])

  const CopyIcon = icons.Copy
  const CheckIcon = icons.Check
  const shortcutKeys = quoteShortcutKeys()

  const handleQuote = () => {
    void quoteSelection($activeSelection.get())
  }

  const handleCopy = () => {
    void copySelectionAsQuote($activeSelection.get()).then((ok) => {
      // The clipboard write is async: the popover may be gone by now.
      if (!ok || !mountedRef.current || typeof window === 'undefined') return
      setCopied(true)
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current)
      }
      copiedTimerRef.current = window.setTimeout(() => {
        setCopied(false)
        copiedTimerRef.current = null
      }, COPIED_FEEDBACK_MS)
    })
  }

  const copyLabel = copied ? t('action.copied') : t('action.copyQuote')

  return (
    <>
      <span
        aria-hidden="true"
        data-quickquote-probe=""
        ref={probeRef}
        style={{ position: 'fixed', left: 0, top: 0, width: 0, height: 0, pointerEvents: 'none', visibility: 'hidden' }}
      />
      {selection ? (
        <Popover
          key={selection.selectionKey}
          modal={false}
          onOpenChange={(open) => {
            if (!open) $activeSelection.set(null)
          }}
          open
        >
          <PopoverTrigger asChild>
            <span
              aria-hidden="true"
              data-quickquote-anchor=""
              style={{
                position: 'fixed',
                left: `${selection.anchor.left - originOffset.x}px`,
                top: `${selection.anchor.top - originOffset.y}px`,
                width: `${Math.max(1, selection.anchor.width)}px`,
                height: `${Math.max(1, selection.anchor.height)}px`,
                pointerEvents: 'none',
                visibility: 'hidden'
              }}
            />
          </PopoverTrigger>
          <PopoverContent
            align="center"
            aria-label={t('popover.ariaLabel')}
            arrowPadding={14}
            className="w-auto min-w-0 rounded-full p-1 shadow-nous motion-reduce:animate-none motion-reduce:transition-none"
            collisionPadding={12}
            data-quickquote-ui="popover"
            onCloseAutoFocus={(event) => event.preventDefault()}
            onEscapeKeyDown={() => $activeSelection.set(null)}
            onMouseDown={(event) => event.preventDefault()}
            onOpenAutoFocus={(event) => event.preventDefault()}
            role="toolbar"
            side={selection.anchor.preferredSide}
            sideOffset={8}
            updatePositionStrategy="always"
          >
            <div className="flex items-center gap-0.5" data-quickquote-ui="actions">
              <Button
                aria-label={t('action.quoteSelection')}
                className="h-7 rounded-full px-2.5 text-xs font-medium text-foreground hover:bg-(--chrome-action-hover)"
                data-quickquote-action="quote"
                onClick={handleQuote}
                onMouseDown={(event) => event.preventDefault()}
                size="xs"
                type="button"
                variant="ghost"
              >
                <QuoteMarkIcon className="text-(--ui-accent)" />
                <span>{t('action.quote')}</span>
                <KbdGroup aria-hidden="true" className="ml-0.5 opacity-80" keys={shortcutKeys} size="sm" />
              </Button>
              <span aria-hidden="true" className="mx-0.5 h-3.5 w-px bg-(--ui-stroke-tertiary)" />
              <Tip label={copyLabel} side={selection.anchor.preferredSide}>
                <Button
                  aria-label={copyLabel}
                  className={cn(
                    'size-7 rounded-full text-(--ui-text-secondary) hover:bg-(--chrome-action-hover) hover:text-foreground',
                    copied && 'text-(--ui-green)'
                  )}
                  data-quickquote-action="copy"
                  onClick={handleCopy}
                  onMouseDown={(event) => event.preventDefault()}
                  size="icon-xs"
                  type="button"
                  variant="ghost"
                >
                  {copied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
                </Button>
              </Tip>
            </div>
            <span aria-live="polite" className="sr-only" role="status">
              {copied ? t('action.copied') : ''}
            </span>
          </PopoverContent>
        </Popover>
      ) : null}
    </>
  )
}
