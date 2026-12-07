import { Button, cn, icons, Tip, useComposerSession, useValue } from '@hermes/plugin-sdk'
import { useEffect, useId, useLayoutEffect, useRef } from 'react'

import { clearTrackedQuotes, removeTrackedQuote, syncSessionQuotesWithDraft } from '../actions'
import { useQuickQuoteI18n } from '../i18n'
import {
  $popoverHostToken,
  $quotesBySession,
  $settings,
  $surfaceRevision,
  composerAddressForComposer,
  isStripKeyAmbiguous,
  type QuotedEntry,
  registerComposerSurface,
  sessionKeyForComposer,
  unregisterComposerSurface
} from '../state'
import { QuickQuotePopover } from './QuickQuotePopover'
import { QuoteMarkIcon } from './QuoteMarkIcon'

const TIP_PREVIEW_MAX = 280

function tipPreview(raw: string): string {
  const flat = raw.replace(/\s+/g, ' ').trim()
  return flat.length > TIP_PREVIEW_MAX ? `${flat.slice(0, TIP_PREVIEW_MAX - 1)}…` : flat
}

function QuoteStripRow({
  describedBy,
  disabled,
  entry,
  onRemove,
  t
}: {
  describedBy?: string
  disabled: boolean
  entry: QuotedEntry
  onRemove: (entry: QuotedEntry) => void
  t: (key: string, ...args: unknown[]) => string
}) {
  const XIcon = icons.X
  const fullText = tipPreview(entry.rawText)
  // Tip only what the row cannot show (DESIGN.md: only truncated text gets a tooltip).
  const hiddenText = entry.lineCount > 1 || fullText !== entry.preview ? fullText : undefined

  return (
    <div className="flex min-w-0 items-center gap-1.5 rounded-md py-px" data-quickquote-ui="strip-row">
      <span aria-hidden="true" className="w-0.5 shrink-0 self-stretch rounded-full bg-(--ui-accent)" />
      {entry.isCode ? (
        <span className="inline-flex shrink-0 items-center rounded bg-(--ui-bg-quaternary) px-1 py-px font-mono text-[0.625rem] text-(--ui-text-secondary)">
          {entry.codeLanguage || t('strip.code')}
        </span>
      ) : null}
      <Tip label={hiddenText} side="top">
        <span className="min-w-0 flex-1 truncate text-[0.7rem] text-muted-foreground/88">{entry.preview}</span>
      </Tip>
      {entry.lineCount > 1 ? (
        <span className="shrink-0 font-mono text-[0.625rem] tabular-nums text-(--ui-text-tertiary)">
          {t('strip.lines', entry.lineCount)}
        </span>
      ) : null}
      <Button
        aria-label={t('action.removeQuoteNamed', entry.preview)}
        aria-describedby={describedBy}
        className="shrink-0 text-(--ui-text-tertiary)"
        data-quickquote-action="remove-quote"
        disabled={disabled}
        onClick={() => onRemove(entry)}
        size="icon-xs"
        type="button"
        variant="ghost"
      >
        <XIcon className="size-3" />
      </Button>
    </div>
  )
}

/** Desktop stamps the composer host with its ChatView's surface id, docked or floating. */
function composerSurfaceIdOf(el: HTMLElement | null): string | null {
  return (
    el?.closest('[data-composer-owner]')?.getAttribute('data-composer-owner') ??
    el?.closest('[data-composer-surface-id]')?.getAttribute('data-composer-surface-id') ??
    null
  )
}

/** `main` / `tile:<id>` of this composer; a floating host carries it as `data-floating-composer-target`. */
function composerTargetOf(el: HTMLElement | null): string | null {
  return (
    el?.closest('[data-floating-composer-target]')?.getAttribute('data-floating-composer-target') ??
    el?.closest('[data-composer-target]')?.getAttribute('data-composer-target') ??
    null
  )
}

function isMarkerVisible(el: HTMLElement | null): boolean {
  if (!el || !el.isConnected) return false
  // Keep-alive tabs stay mounted but are flagged hidden by the pane shell.
  return el.closest('[data-pane-hidden]') === null
}

/**
 * Mounted inside `COMPOSER_AREAS.top` (one instance per mounted composer):
 *  1. Registers this composer surface (target + session) so quotes route to the
 *     exact composer whose thread the user selected from, and so exactly one
 *     visible instance hosts the floating `QuickQuotePopover`.
 *  2. Renders a compact, per-session strip of quoted excerpts directly above
 *     the input, styled like the composer's own banners. Renders nothing when empty.
 */
export function ComposerQuoteSurface() {
  const session = useComposerSession()
  const settings = useValue($settings)
  const quotesBySession = useValue($quotesBySession)
  const popoverHostToken = useValue($popoverHostToken)
  useValue($surfaceRevision)
  const t = useQuickQuoteI18n()
  const instanceToken = useId()
  const markerRef = useRef<HTMLSpanElement | null>(null)

  const stripKey = sessionKeyForComposer(session)
  const composerAddress = composerAddressForComposer(session)

  useLayoutEffect(() => {
    registerComposerSurface({
      token: instanceToken,
      // Read live: a popped-out composer is re-parented under `document.body`
      // (Desktop floating-surface.tsx), so cache nothing.
      getSurfaceId: () => composerSurfaceIdOf(markerRef.current),
      getComposerTarget: () => composerTargetOf(markerRef.current),
      sessionId: session.sessionId,
      storedSessionId: session.storedSessionId,
      isVisible: () => isMarkerVisible(markerRef.current)
    })
    return () => unregisterComposerSurface(instanceToken)
  }, [instanceToken, session.sessionId, session.storedSessionId])

  // Returning to a session reconciles its strip with whatever the draft holds now.
  useEffect(() => {
    void syncSessionQuotesWithDraft(stripKey, composerAddress)
  }, [stripKey, composerAddress])

  const entries = quotesBySession[stripKey] ?? []
  const showStrip = settings.showComposerStrip && entries.length > 0
  // The same chat open twice (main + tile): Desktop cannot tell the two drafts
  // apart by session id, so editing controls stay off until one closes.
  const locked = isStripKeyAmbiguous(stripKey)
  const lockedNoteId = `${instanceToken}-locked`

  return (
    <>
      <span data-quickquote-ui="surface-marker" hidden ref={markerRef} />
      {popoverHostToken === instanceToken ? <QuickQuotePopover /> : null}
      {showStrip ? (
        <div
          aria-label={t('strip.quoting')}
          className={cn(
            'mb-1.5 flex w-full min-w-0 flex-col gap-0.5 rounded-lg px-2 py-1',
            'border border-[color-mix(in_srgb,var(--dt-composer-ring)_32%,transparent)] bg-accent/18'
          )}
          data-quickquote-ui="composer-strip"
          role="region"
        >
          <div className="flex min-h-6 items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5 text-[0.7rem] font-medium text-muted-foreground/88">
              <QuoteMarkIcon className="size-3 text-(--ui-accent)" />
              <span className="truncate">{t('strip.quoting')}</span>
              {entries.length > 1 ? (
                <span className="shrink-0 rounded-full bg-(--ui-bg-quaternary) px-1.5 py-px font-mono text-[0.625rem] tabular-nums text-(--ui-text-tertiary)">
                  {t('strip.count', entries.length)}
                </span>
              ) : null}
            </div>
            {entries.length > 1 ? (
              <Button
                aria-describedby={locked ? lockedNoteId : undefined}
                className="shrink-0"
                data-quickquote-action="clear-all"
                disabled={locked}
                onClick={() => void clearTrackedQuotes(stripKey, composerAddress)}
                size="micro"
                type="button"
                variant="text"
              >
                {t('action.clearAll')}
              </Button>
            ) : null}
          </div>
          {locked ? (
            <p className="text-[0.66rem] leading-4 text-(--ui-text-tertiary)" id={lockedNoteId}>
              {t('strip.locked')}
            </p>
          ) : null}
          <div className="flex max-h-32 min-w-0 flex-col gap-0.5 overflow-y-auto pb-0.5">
            {entries.map((entry) => (
              <QuoteStripRow
                describedBy={locked ? lockedNoteId : undefined}
                disabled={locked}
                entry={entry}
                key={entry.id}
                onRemove={(item) => void removeTrackedQuote(stripKey, item, composerAddress)}
                t={t}
              />
            ))}
          </div>
        </div>
      ) : null}
    </>
  )
}
