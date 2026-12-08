import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  COMPOSER_AREAS,
  type ComposerMiddleware,
  KEYBINDS_AREA,
  type KeybindContribution,
  PALETTE_AREA,
  type PaletteContribution,
  type PluginContext,
  type PluginContribution,
  type PluginSettingsPage
} from '@hermes/plugin-sdk'
import plugin from '../src/plugin'
import { $activeSelection, $popoverHostToken, $quotesBySession, noteComposerEdit, resetAllState } from '../src/state'
import {
  __mockComposer,
  __mockLocale,
  haptic,
  MockComposerSessionProvider,
  registerMockPluginI18n,
  translateMockPlugin,
  writeClipboardText
} from './mocks/hermes-sdk'

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON() {
      return this
    }
  } as DOMRect
}

function createHarness() {
  const contributions: PluginContribution[] = []
  const settingsPages: PluginSettingsPage[] = []
  const disposers: Array<() => void> = []
  const storageMap = new Map<string, unknown>()
  const eventListeners = new Map<string, Array<(e: { type?: string; [k: string]: unknown }) => void>>()
  const localeListeners: Array<() => void> = []

  const ctx: PluginContext = {
    source: 'plugin:hermes-quickquote',
    register(c) {
      contributions.push(c)
      return () => {
        const idx = contributions.indexOf(c)
        if (idx >= 0) contributions.splice(idx, 1)
      }
    },
    registerMany(cs) {
      cs.forEach((c) => contributions.push(c))
      return () => {
        cs.forEach((c) => {
          const idx = contributions.indexOf(c)
          if (idx >= 0) contributions.splice(idx, 1)
        })
      }
    },
    registerSettingsPage(page) {
      settingsPages.push(page)
      return () => {
        const idx = settingsPages.indexOf(page)
        if (idx >= 0) settingsPages.splice(idx, 1)
      }
    },
    onDispose(fn) {
      disposers.push(fn)
    },
    onEvent(type, listener) {
      const list = eventListeners.get(type) ?? []
      list.push(listener)
      eventListeners.set(type, list)
      return () => {
        const idx = list.indexOf(listener)
        if (idx >= 0) list.splice(idx, 1)
      }
    },
    setTimeout(fn, ms) {
      const id = window.setTimeout(fn, ms)
      const off = () => window.clearTimeout(id)
      disposers.push(off)
      return off
    },
    setInterval(fn, ms) {
      const id = window.setInterval(fn, ms)
      const off = () => window.clearInterval(id)
      disposers.push(off)
      return off
    },
    addEventListener(target, type, listener, options) {
      target.addEventListener(type, listener, options)
      const off = () => target.removeEventListener(type, listener, options)
      disposers.push(off)
      return off
    },
    storage: {
      get<T>(key: string, fallback: T): T {
        return storageMap.has(key) ? (storageMap.get(key) as T) : fallback
      },
      set(key: string, value: unknown) {
        storageMap.set(key, value)
      }
    },
    i18n: {
      register(bundles) {
        const off = registerMockPluginI18n(plugin.id, bundles)
        disposers.push(off)
        return off
      },
      t(key, ...args) {
        return translateMockPlugin(plugin.id, key, ...args)
      },
      onLocaleChange(listener) {
        localeListeners.push(listener)
        return () => {
          const idx = localeListeners.indexOf(listener)
          if (idx >= 0) localeListeners.splice(idx, 1)
        }
      }
    }
  }

  plugin.register(ctx)

  return {
    contributions,
    settingsPages,
    storageMap,
    emitGatewayEvent(event: { type: string; [k: string]: unknown }) {
      ;(eventListeners.get('*') ?? []).forEach((fn) => fn(event))
      ;(eventListeners.get(event.type) ?? []).forEach((fn) => fn(event))
    },
    setLocale(locale: string) {
      __mockLocale.set(locale)
      localeListeners.forEach((fn) => fn())
    },
    composerTop() {
      return contributions.find((c) => c.area === COMPOSER_AREAS.top)!
    },
    dispose() {
      disposers.splice(0).forEach((fn) => fn())
    }
  }
}

function selectRange(node: Node, start: number, end: number, rect: DOMRect = makeRect(220, 200, 180, 20)) {
  const range = document.createRange()
  range.setStart(node, start)
  range.setEnd(node, end)
  range.getClientRects = () => [rect] as unknown as DOMRectList
  range.getBoundingClientRect = () => rect

  const sel = window.getSelection()!
  sel.removeAllRanges()
  sel.addRange(range)
  return range
}

async function flushAsync(ms = 60) {
  await act(async () => {
    vi.advanceTimersByTime(ms)
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

async function selectAndSettle(node: Node, start: number, end: number, rect?: DOMRect) {
  selectRange(node, start, end, rect)
  act(() => {
    document.dispatchEvent(new Event('selectionchange'))
  })
  await flushAsync(60)
}

async function click(el: Element) {
  await act(async () => {
    fireEvent.click(el)
    for (let i = 0; i < 8; i += 1) await Promise.resolve()
  })
}

/** A user edit the way the real composer produces it: provenance recorded first (beforeinput / paste), then the DOM changes. */
function userTypes(sessionId: string, text: string, replaced: { length?: number; opaque?: boolean } = { length: 0 }) {
  noteComposerEdit(replaced)
  __mockComposer.drafts.set(sessionId, text)
}

function MainSurface({
  h,
  replyId,
  text,
  sessionId = 'sess-main'
}: {
  h: ReturnType<typeof createHarness>
  replyId: string
  text: string
  sessionId?: string
}) {
  return (
    <div data-chat-surface="" data-composer-target="main">
      <div data-role="assistant">
        <p id={replyId}>{text}</p>
      </div>
      <MockComposerSessionProvider value={{ sessionId, storedSessionId: sessionId }}>
        {h.composerTop().render!()}
      </MockComposerSessionProvider>
    </div>
  )
}

describe('hermes-quickquote plugin end-to-end', () => {
  let disposePlugin: (() => void) | null = null

  beforeEach(() => {
    vi.useFakeTimers()
    __mockComposer.reset()
    __mockLocale.set('en')
    writeClipboardText.mockClear()
    haptic.mockClear()
    resetAllState()
  })

  afterEach(() => {
    cleanup()
    disposePlugin?.()
    disposePlugin = null
    resetAllState()
    window.getSelection()?.removeAllRanges()
    vi.useRealTimers()
  })

  it('registers composer.top, passive middleware, keybind, palette and settings page', () => {
    const h = createHarness()
    disposePlugin = h.dispose

    expect(h.contributions.some((c) => c.area === COMPOSER_AREAS.top)).toBe(true)
    const kb = h.contributions.find((c) => c.area === KEYBINDS_AREA)?.data as KeybindContribution
    expect(kb.id).toBe('quickquote.quoteSelection')
    expect(kb.category).toBe('composer')
    expect(kb.defaults).toEqual(['alt+q'])

    const paletteEntries = h.contributions
      .filter((c) => c.area === PALETTE_AREA)
      .map((c) => c.data as PaletteContribution)
    expect(paletteEntries.map((p) => p.id)).toEqual([
      'quickquote.quoteSelection',
      'quickquote.copySelection',
      'quickquote.clearQuotes'
    ])
    expect(paletteEntries[0]?.action).toBe('quickquote.quoteSelection')

    expect(h.settingsPages).toHaveLength(1)
    expect(h.settingsPages[0]?.icon).toBe('quote')
  })

  it('middleware is a pure pass-through: never edits or cancels a send', async () => {
    const h = createHarness()
    disposePlugin = h.dispose
    const mw = h.contributions.find((c) => c.area === COMPOSER_AREAS.middleware)?.data as ComposerMiddleware
    const draft = { text: '> quoted\n\nmy reply', attachments: [] }
    const out = await mw.handler(draft)
    expect(out).toBe(draft)
  })

  it('waits for pointerup while dragging, then reveals popover, inserts quote, shows strip, removes cleanly', async () => {
    const h = createHarness()
    disposePlugin = h.dispose
    render(<MainSurface h={h} replyId="reply" text="Use deterministic verifiers before merging." />)

    expect(screen.queryByRole('toolbar')).toBeNull()
    expect(document.querySelector('[data-quickquote-ui="composer-strip"]')).toBeNull()

    const replyEl = document.getElementById('reply')!
    act(() => {
      document.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      selectRange(replyEl.firstChild!, 4, 27)
      document.dispatchEvent(new Event('selectionchange'))
    })
    await flushAsync(100)
    expect(screen.queryByRole('toolbar')).toBeNull()

    act(() => {
      window.dispatchEvent(new Event('pointerup'))
    })
    await flushAsync(30)

    const toolbar = screen.getByRole('toolbar')
    expect(toolbar.getAttribute('data-mock-position-strategy')).toBe('always')
    expect(toolbar.getAttribute('aria-label')).toBe('Quick Quote actions')
    // No native title= tooltips anywhere in plugin UI (DESIGN.md: use Tip).
    expect(document.querySelector('[data-quickquote-ui] [title]')).toBeNull()

    await click(screen.getByRole('button', { name: 'Quote selected text' }))

    expect(__mockComposer.drafts.get('sess-main')).toBe('> deterministic verifiers\n\n')
    expect(screen.queryByRole('toolbar')).toBeNull()

    const strip = document.querySelector('[data-quickquote-ui="composer-strip"]')
    expect(strip).not.toBeNull()
    expect(strip?.textContent).toContain('deterministic verifiers')

    await click(screen.getByRole('button', { name: 'Remove quote: deterministic verifiers' }))

    expect(__mockComposer.drafts.get('sess-main')).toBe('')
    expect(document.querySelector('[data-quickquote-ui="composer-strip"]')).toBeNull()
  })

  it('dismisses popover on Escape without clearing selection, and quotes via keybind', async () => {
    const h = createHarness()
    disposePlugin = h.dispose
    const kb = h.contributions.find((c) => c.area === KEYBINDS_AREA)!.data as KeybindContribution
    render(<MainSurface h={h} replyId="esc-reply" text="Keybind driven quoting works smoothly." />)

    await selectAndSettle(document.getElementById('esc-reply')!.firstChild!, 0, 22)
    expect(screen.getByRole('toolbar')).toBeTruthy()

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape' }))
    })
    expect(screen.queryByRole('toolbar')).toBeNull()
    expect(window.getSelection()?.toString()).toBe('Keybind driven quoting')

    await act(async () => {
      kb.run()
      for (let i = 0; i < 8; i += 1) await Promise.resolve()
    })
    expect(__mockComposer.drafts.get('sess-main')).toBe('> Keybind driven quoting\n\n')
  })

  it('palette quote still works after opening ⌘K collapsed the DOM selection (TTL snapshot)', async () => {
    const h = createHarness()
    disposePlugin = h.dispose
    const paletteQuote = h.contributions.find(
      (c) => c.area === PALETTE_AREA && (c.data as PaletteContribution).id === 'quickquote.quoteSelection'
    )!.data as PaletteContribution
    render(<MainSurface h={h} replyId="pal" text="Palette quoting keeps context." />)

    await selectAndSettle(document.getElementById('pal')!.firstChild!, 0, 16)
    // Opening the palette focuses its input: DOM selection collapses and the popover closes.
    act(() => {
      window.getSelection()!.removeAllRanges()
      document.dispatchEvent(new Event('selectionchange'))
    })
    await flushAsync(60)
    expect($activeSelection.get()).toBeNull()

    await act(async () => {
      paletteQuote.run()
      for (let i = 0; i < 8; i += 1) await Promise.resolve()
    })
    expect(__mockComposer.drafts.get('sess-main')).toBe('> Palette quoting\n\n')
  })

  it('supports multiple quotes per session and Clear all while preserving user prose', async () => {
    const h = createHarness()
    disposePlugin = h.dispose
    render(<MainSurface h={h} replyId="multi" text="First critical claim and second subtle point." />)

    const node = document.getElementById('multi')!.firstChild!

    await selectAndSettle(node, 0, 20)
    await click(screen.getByRole('button', { name: 'Quote selected text' }))
    await selectAndSettle(node, 25, 44)
    await click(screen.getByRole('button', { name: 'Quote selected text' }))

    expect($quotesBySession.get()['sess-main']).toHaveLength(2)
    expect(document.querySelector('[data-quickquote-ui="composer-strip"]')?.textContent).toContain('2 quotes')

    userTypes('sess-main', `${__mockComposer.drafts.get('sess-main')}Please compare both points.`)

    await click(screen.getByRole('button', { name: 'Clear all' }))

    expect(__mockComposer.drafts.get('sess-main')).toBe('Please compare both points.')
    expect(document.querySelector('[data-quickquote-ui="composer-strip"]')).toBeNull()
  })

  it('isolates quote strips per split tile and renders only a single popover', async () => {
    const h = createHarness()
    disposePlugin = h.dispose
    const top = h.composerTop()

    render(
      <>
        <div data-chat-surface="" data-composer-target="tile:sess-A">
          <div data-role="assistant">
            <p id="reply-a">Alpha tile answer</p>
          </div>
          <div data-testid="composer-a">
            <MockComposerSessionProvider value={{ sessionId: 'sess-A', storedSessionId: 'sess-A' }}>
              {top.render!()}
            </MockComposerSessionProvider>
          </div>
        </div>
        <div data-chat-surface="" data-composer-target="tile:sess-B">
          <div data-role="assistant">
            <p id="reply-b">Beta tile answer</p>
          </div>
          <div data-testid="composer-b">
            <MockComposerSessionProvider value={{ sessionId: 'sess-B', storedSessionId: 'sess-B' }}>
              {top.render!()}
            </MockComposerSessionProvider>
          </div>
        </div>
      </>
    )

    await selectAndSettle(document.getElementById('reply-b')!.firstChild!, 0, 9, makeRect(700, 240, 120, 20))
    expect(screen.getAllByRole('toolbar')).toHaveLength(1)
    // Host election follows the composer whose thread holds the selection.
    expect(screen.getByTestId('composer-b').querySelector('[data-quickquote-probe]')).not.toBeNull()

    await click(screen.getByRole('button', { name: 'Quote selected text' }))

    expect(__mockComposer.drafts.get('sess-B')).toBe('> Beta tile\n\n')
    expect(__mockComposer.drafts.get('sess-A')).toBeUndefined()
    expect(screen.getByTestId('composer-a').querySelector('[data-quickquote-ui="composer-strip"]')).toBeNull()
    expect(screen.getByTestId('composer-b').querySelector('[data-quickquote-ui="composer-strip"]')).not.toBeNull()
  })

  it('fails closed when the same session is mounted in two composers (ambiguous target)', async () => {
    const h = createHarness()
    disposePlugin = h.dispose
    const top = h.composerTop()

    render(
      <>
        <div data-chat-surface="" data-composer-target="main">
          <div data-role="assistant">
            <p id="dup">Duplicated session answer</p>
          </div>
          <MockComposerSessionProvider value={{ sessionId: 'sess-X', storedSessionId: 'sess-X' }}>
            {top.render!()}
          </MockComposerSessionProvider>
        </div>
        <div data-chat-surface="" data-composer-target="tile:sess-X">
          <MockComposerSessionProvider value={{ sessionId: 'sess-X', storedSessionId: 'sess-X' }}>
            {top.render!()}
          </MockComposerSessionProvider>
        </div>
      </>
    )

    await selectAndSettle(document.getElementById('dup')!.firstChild!, 0, 10)
    await click(screen.getByRole('button', { name: 'Quote selected text' }))

    expect(__mockComposer.insertText).not.toHaveBeenCalled()
    expect(__mockComposer.setDraft).not.toHaveBeenCalled()
    expect($quotesBySession.get()['sess-X']).toBeUndefined()
  })

  it('never quotes a remembered selection from chat A into chat B after the composer switches', async () => {
    const h = createHarness()
    disposePlugin = h.dispose
    const paletteQuote = h.contributions.find(
      (c) => c.area === PALETTE_AREA && (c.data as PaletteContribution).id === 'quickquote.quoteSelection'
    )!.data as PaletteContribution

    const view = render(<MainSurface h={h} replyId="chat-a" sessionId="sess-A" text="Chat A says something specific." />)
    await selectAndSettle(document.getElementById('chat-a')!.firstChild!, 0, 6)
    expect($activeSelection.get()?.ownerKey).toBe('sess-A')

    // Palette opens (DOM selection collapses), then the primary composer switches to chat B.
    act(() => {
      window.getSelection()!.removeAllRanges()
      document.dispatchEvent(new Event('selectionchange'))
    })
    await flushAsync(60)
    view.rerender(<MainSurface h={h} replyId="chat-b" sessionId="sess-B" text="Chat B is a different thread." />)

    await act(async () => {
      paletteQuote.run()
      for (let i = 0; i < 8; i += 1) await Promise.resolve()
    })

    expect(__mockComposer.setDraft).not.toHaveBeenCalled()
    expect(__mockComposer.drafts.get('sess-B')).toBeUndefined()
    expect($quotesBySession.get()['sess-B']).toBeUndefined()
  })

  it('drops a queued quote when its composer changed sessions before the write ran', async () => {
    const h = createHarness()
    disposePlugin = h.dispose
    const view = render(<MainSurface h={h} replyId="race" sessionId="sess-A" text="Race condition target text." />)

    await selectAndSettle(document.getElementById('race')!.firstChild!, 0, 4)
    const selection = $activeSelection.get()!

    // Hold the per-session queue so the quote waits behind an earlier operation.
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const { enqueueComposerOp } = await import('../src/composer-bridge')
    void enqueueComposerOp('sess-A', () => gate)
    const { quoteSelection } = await import('../src/actions')
    const pending = quoteSelection(selection)

    view.rerender(<MainSurface h={h} replyId="race-b" sessionId="sess-B" text="Other chat." />)
    await act(async () => {
      release()
      await pending
    })

    expect(await pending).toBe(false)
    expect(__mockComposer.setDraft).not.toHaveBeenCalled()
  })

  it('locks strip remove / clear while the same chat is open in two composers', async () => {
    const h = createHarness()
    disposePlugin = h.dispose
    const top = h.composerTop()
    const Tile = () => (
      <div data-chat-surface="" data-composer-target="tile:sess-main" data-testid="dup-tile">
        <MockComposerSessionProvider value={{ sessionId: 'sess-main', storedSessionId: 'sess-main' }}>
          {top.render!()}
        </MockComposerSessionProvider>
      </div>
    )

    const view = render(<MainSurface h={h} replyId="lock" text="Lock the strip safely." />)
    await selectAndSettle(document.getElementById('lock')!.firstChild!, 0, 4)
    await click(screen.getByRole('button', { name: 'Quote selected text' }))
    expect($quotesBySession.get()['sess-main']).toHaveLength(1)

    view.rerender(
      <>
        <MainSurface h={h} replyId="lock" text="Lock the strip safely." />
        <Tile />
      </>
    )
    const removeButtons = screen.getAllByRole('button', { name: 'Remove quote: Lock' })
    expect(removeButtons).toHaveLength(2)
    removeButtons.forEach((b) => expect((b as HTMLButtonElement).disabled).toBe(true))
    // …and says why.
    const note = screen.getAllByText('This chat is open in two panes — close one to remove quotes here.')
    expect(note).toHaveLength(2)
    expect(removeButtons[0]!.getAttribute('aria-describedby')).toBe(note[0]!.id)

    __mockComposer.setDraft.mockClear()
    const { removeTrackedQuote, syncSessionQuotesWithDraft } = await import('../src/actions')
    const entry = $quotesBySession.get()['sess-main']![0]!
    expect(await removeTrackedQuote('sess-main', entry)).toBe(false)
    __mockComposer.drafts.set('sess-main', '')
    await syncSessionQuotesWithDraft('sess-main')
    expect(__mockComposer.setDraft).not.toHaveBeenCalled()
    expect($quotesBySession.get()['sess-main']).toHaveLength(1)

    // The duplicate closes → controls come back.
    view.rerender(<MainSurface h={h} replyId="lock" text="Lock the strip safely." />)
    expect((screen.getByRole('button', { name: 'Remove quote: Lock' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('notices a queued send that clears the composer later, without any plugin event', async () => {
    const h = createHarness()
    disposePlugin = h.dispose
    render(<MainSurface h={h} replyId="queued" text="Queue this excerpt please." />)

    await selectAndSettle(document.getElementById('queued')!.firstChild!, 0, 10)
    await click(screen.getByRole('button', { name: 'Quote selected text' }))
    expect($quotesBySession.get()['sess-main']).toHaveLength(1)

    // Submit middleware ran, the server admitted the queued draft 350 ms later and Desktop cleared it.
    const mw = h.contributions.find((c) => c.area === COMPOSER_AREAS.middleware)!.data as ComposerMiddleware
    await mw.handler({ text: __mockComposer.drafts.get('sess-main')!, attachments: [] })
    await flushAsync(350)
    __mockComposer.drafts.set('sess-main', '')
    await flushAsync(1100)

    expect($quotesBySession.get()['sess-main']).toBeUndefined()
  })

  it('Remove deletes the inserted quote, never an identical paragraph the user typed below it', async () => {
    const h = createHarness()
    disposePlugin = h.dispose
    render(<MainSurface h={h} replyId="dup-below" text="alpha and more" />)

    await selectAndSettle(document.getElementById('dup-below')!.firstChild!, 0, 5)
    await click(screen.getByRole('button', { name: 'Quote selected text' }))
    expect(__mockComposer.drafts.get('sess-main')).toBe('> alpha\n\n')

    // The user writes a reply and then their own `> alpha` paragraph.
    userTypes('sess-main', '> alpha\n\nMy reply\n\n> alpha')
    await flushAsync(1100)

    await click(screen.getByRole('button', { name: 'Remove quote: alpha' }))
    expect(__mockComposer.drafts.get('sess-main')).toBe('My reply\n\n> alpha')
    expect($quotesBySession.get()['sess-main']).toBeUndefined()
  })

  it('Remove of a short markdown quote never cuts a matching line inside a later XML quote', async () => {
    const h = createHarness()
    disposePlugin = h.dispose
    render(<MainSurface h={h} replyId="xml-mix" text="alpha" />)

    await selectAndSettle(document.getElementById('xml-mix')!.firstChild!, 0, 5)
    await click(screen.getByRole('button', { name: 'Quote selected text' }))

    // A second quote (XML style, fenced code) that contains `> alpha` on its own line.
    const xml = '<quote>\n```\n\n> alpha\n\n```\n</quote>'
    const { currentEditSeq, recordQuoteForSession } = await import('../src/state')
    const before = __mockComposer.drafts.get('sess-main')!
    const after = `${before}${xml}\n\n`
    __mockComposer.drafts.set('sess-main', after)
    act(() => {
      recordQuoteForSession('sess-main', {
        rawText: '> alpha',
        isCode: true,
        codeLanguage: null,
        before,
        after,
        span: { start: before.length, block: xml },
        seq: currentEditSeq()
      })
    })

    const [first] = $quotesBySession.get()['sess-main']!
    const { removeTrackedQuote } = await import('../src/actions')
    await act(async () => {
      expect(await removeTrackedQuote('sess-main', first!)).toBe(true)
    })
    expect(__mockComposer.drafts.get('sess-main')).toBe(`${xml}\n\n`)
    expect($quotesBySession.get()['sess-main']).toHaveLength(1)
  })

  it('keeps tracking a quote when the reply is typed directly under it', async () => {
    const h = createHarness()
    disposePlugin = h.dispose
    render(<MainSurface h={h} replyId="tight" text="Keep me tracked." />)

    await selectAndSettle(document.getElementById('tight')!.firstChild!, 0, 7)
    await click(screen.getByRole('button', { name: 'Quote selected text' }))
    userTypes('sess-main', '> Keep me\nMy reply')
    await flushAsync(1100)

    expect($quotesBySession.get()['sess-main']).toHaveLength(1)
    await click(screen.getByRole('button', { name: 'Remove quote: Keep me' }))
    expect(__mockComposer.drafts.get('sess-main')).toBe('My reply')
  })

  it('drops (never guesses) a quote the user edited, leaving the draft untouched', async () => {
    const h = createHarness()
    disposePlugin = h.dispose
    render(<MainSurface h={h} replyId="edited" text="Original excerpt here." />)

    await selectAndSettle(document.getElementById('edited')!.firstChild!, 0, 8)
    await click(screen.getByRole('button', { name: 'Quote selected text' }))
    userTypes('sess-main', '> Original, reworded by me\n\n')
    await flushAsync(1100)

    expect($quotesBySession.get()['sess-main']).toBeUndefined()
    expect(__mockComposer.drafts.get('sess-main')).toBe('> Original, reworded by me\n\n')
  })

  it('removing one of two identical quotes keeps the other tracked and removable', async () => {
    const h = createHarness()
    disposePlugin = h.dispose
    render(<MainSurface h={h} replyId="twins" text="twin text" />)
    const node = document.getElementById('twins')!.firstChild!

    await selectAndSettle(node, 0, 4)
    await click(screen.getByRole('button', { name: 'Quote selected text' }))
    await selectAndSettle(node, 0, 4)
    await click(screen.getByRole('button', { name: 'Quote selected text' }))
    expect(__mockComposer.drafts.get('sess-main')).toBe('> twin\n\n> twin\n\n')

    const [first] = screen.getAllByRole('button', { name: 'Remove quote: twin' })
    await click(first!)
    expect(__mockComposer.drafts.get('sess-main')).toBe('> twin\n\n')
    expect($quotesBySession.get()['sess-main']).toHaveLength(1)

    await click(screen.getByRole('button', { name: 'Remove quote: twin' }))
    expect(__mockComposer.drafts.get('sess-main')).toBe('')
  })

  it('Remove never deletes text from a draft the user replaced wholesale (Ctrl+A + paste)', async () => {
    const h = createHarness()
    disposePlugin = h.dispose
    render(<MainSurface h={h} replyId="replaced" text="Use the stable API." />)

    await selectAndSettle(document.getElementById('replaced')!.firstChild!, 0, 19)
    await click(screen.getByRole('button', { name: 'Quote selected text' }))
    const quoted = __mockComposer.drafts.get('sess-main')!
    expect(quoted).toBe('> Use the stable API.\n\n')

    // Select-all + paste of a draft that happens to repeat the quote line.
    const pasted = 'Release notes\n\n> Use the stable API.\n\nSee the migration guide.'
    userTypes('sess-main', pasted, { length: quoted.length })
    await flushAsync(1100)

    expect($quotesBySession.get()['sess-main']).toBeUndefined()
    expect(screen.queryByRole('button', { name: /Remove quote/ })).toBeNull()
    expect(__mockComposer.drafts.get('sess-main')).toBe(pasted)
  })

  it('treats a draft change with no observed edit (Desktop repaint) as opaque', async () => {
    const h = createHarness()
    disposePlugin = h.dispose
    render(<MainSurface h={h} replyId="repaint" text="Use the stable API." />)

    await selectAndSettle(document.getElementById('repaint')!.firstChild!, 0, 19)
    await click(screen.getByRole('button', { name: 'Quote selected text' }))
    __mockComposer.drafts.set('sess-main', '> Use the stable API.\n\nSee the migration guide.')
    await flushAsync(1100)

    expect($quotesBySession.get()['sess-main']).toBeUndefined()
  })

  it('records provenance from real composer events (paste over a selection, undo)', async () => {
    const h = createHarness()
    disposePlugin = h.dispose
    render(
      <>
        <MainSurface h={h} replyId="events" text="Use the stable API." />
        <div contentEditable="true" id="fake-editor" suppressContentEditableWarning>
          {'> Use the stable API.'}
        </div>
      </>
    )

    await selectAndSettle(document.getElementById('events')!.firstChild!, 0, 19)
    await click(screen.getByRole('button', { name: 'Quote selected text' }))

    // Select the whole editor text, then paste (the event fires before the DOM changes).
    const editor = document.getElementById('fake-editor')!
    const range = document.createRange()
    range.selectNodeContents(editor)
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(range)
    fireEvent.paste(editor)
    __mockComposer.drafts.set('sess-main', '> Use the stable API.\n\nSee the migration guide.')
    await flushAsync(1100)
    expect($quotesBySession.get()['sess-main']).toBeUndefined()
  })

  it('keeps tracking through ordinary typing recorded by keydown at a collapsed caret', async () => {
    const h = createHarness()
    disposePlugin = h.dispose
    render(
      <>
        <MainSurface h={h} replyId="typing" text="Use the stable API." />
        <div contentEditable="true" id="typing-editor" suppressContentEditableWarning />
      </>
    )

    await selectAndSettle(document.getElementById('typing')!.firstChild!, 0, 19)
    await click(screen.getByRole('button', { name: 'Quote selected text' }))
    window.getSelection()!.removeAllRanges()
    fireEvent.keyDown(document.getElementById('typing-editor')!, { key: 'S' })
    __mockComposer.drafts.set('sess-main', '> Use the stable API.\n\nS')
    await flushAsync(1100)

    expect($quotesBySession.get()['sess-main']).toHaveLength(1)
    await click(screen.getByRole('button', { name: 'Remove quote: Use the stable API.' }))
    expect(__mockComposer.drafts.get('sess-main')).toBe('S')
  })

  it('preserves sentence punctuation on a quoted bare file reference and keeps it removable', async () => {
    const h = createHarness()
    disposePlugin = h.dispose
    render(<MainSurface h={h} replyId="refdot" text="Review @file:report.md." />)
    __mockComposer.setDraft.mockImplementation(async (id: string | null, text: string) => {
      // Desktop: bare `@file:x.` hydrates to a chip that strips trailing punctuation,
      // while fenced ``@file:`x`.`` keeps the period outside the chip.
      __mockComposer.drafts.set(id ?? '', text.replace(/@file:([^\s`]+?)[.,;!?]*(?=\s|$)/g, '@file:`$1`'))
      return true
    })

    await selectAndSettle(document.getElementById('refdot')!.firstChild!, 0, 23)
    await click(screen.getByRole('button', { name: 'Quote selected text' }))
    expect(__mockComposer.drafts.get('sess-main')).toBe('> Review @file:`report.md`.\n\n')
    expect($quotesBySession.get()['sess-main']).toHaveLength(1)

    await click(screen.getByRole('button', { name: /Remove quote: Review/ }))
    expect(__mockComposer.drafts.get('sess-main')).toBe('')
  })

  describe('Wave 4 real-Desktop DOM invariants', () => {
    // Faithful Desktop rich-editor mirror (reference-kinds.ts + rich-editor.ts):
    // hydrates bare `@kind:value` (stripping trailing [,.;!?]+ from unfenced values)
    // into non-editable chip spans, and reads back via `data-ref-text` / `<br>`.
    const DESKTOP_REF = /@(file|folder|url|image|tool|line|terminal|session):(`[^`\n]+`|"[^"\n]+"|'[^'\n]+'|\S+)/g

    const makeChip = (kind: string, raw: string) => {
      const head = raw[0]
      const fenced = raw.length >= 2 && (head === '`' || head === '"' || head === "'") && raw[raw.length - 1] === head
      const id = fenced ? raw.slice(1, -1) : raw.replace(/[,.;!?]+$/, '')
      const fence = !id.includes('`')
        ? `\`${id}\``
        : !id.includes('"')
          ? `"${id}"`
          : !id.includes("'")
            ? `'${id}'`
            : id
      const span = document.createElement('span')
      span.contentEditable = 'false'
      span.dataset.refText = `@${kind}:${fence}`
      span.textContent = id
      return span
    }

    const appendDesktopContents = (target: Node, text: string) => {
      let cursor = 0
      DESKTOP_REF.lastIndex = 0
      const appendLines = (chunk: string) => {
        chunk.split('\n').forEach((line, idx) => {
          if (idx > 0) target.appendChild(document.createElement('br'))
          if (line) target.appendChild(document.createTextNode(line))
        })
      }
      for (const m of text.matchAll(DESKTOP_REF)) {
        const idx = m.index ?? 0
        appendLines(text.slice(cursor, idx))
        target.appendChild(makeChip(m[1]!, m[2]!))
        cursor = idx + m[0].length
      }
      appendLines(text.slice(cursor))
    }

    const paintEditor = (editor: HTMLElement, text: string) => {
      editor.replaceChildren()
      appendDesktopContents(editor, text)
    }

    const readEditor = (node: Node): string => {
      if (node.nodeType === Node.TEXT_NODE) return node.textContent || ''
      if (node.nodeType !== Node.ELEMENT_NODE) return ''
      const el = node as HTMLElement
      if (el.dataset.refText) return el.dataset.refText
      if (el.tagName === 'BR') return '\n'
      return Array.from(node.childNodes).map(readEditor).join('')
    }

    const typeTail = (editor: HTMLElement, text: string): Text => {
      const endRange = document.createRange()
      endRange.selectNodeContents(editor)
      endRange.collapse(false)
      window.getSelection()!.removeAllRanges()
      window.getSelection()!.addRange(endRange)
      fireEvent(editor, new Event('beforeinput', { bubbles: true, cancelable: true }))
      const node = document.createTextNode(text)
      editor.append(node)
      fireEvent.input(editor)
      return node
    }

    function mountDesktopComposer(h: ReturnType<typeof createHarness>) {
      const top = h.composerTop()
      render(
        <div data-chat-surface="" data-composer-surface-id="surf-w4" data-composer-target="main">
          <div data-role="assistant">
            <p id="w4-reply">Use stable API.</p>
            <p id="w4-reply-2">Second excerpt.</p>
            <p id="w5-parent-dir">Use @folder:..</p>
            <p id="w5-unfenceable">Check @file:.</p>
            <p id="w6-terminal-ref">Example: @terminal:demo:10-12.</p>
          </div>
          <form>
            <MockComposerSessionProvider value={{ sessionId: 'sess-w4', storedSessionId: 'sess-w4' }}>
              {top.render!()}
            </MockComposerSessionProvider>
            <div contentEditable="true" id="w4-editor" role="textbox" suppressContentEditableWarning />
          </form>
        </div>
      )
      const editor = document.getElementById('w4-editor')!
      const origGetDraft = __mockComposer.getDraft.getMockImplementation()
      const origSetDraft = __mockComposer.setDraft.getMockImplementation()
      __mockComposer.getDraft.mockImplementation(async (id?: string | null) =>
        id === 'sess-w4' ? readEditor(editor) : __mockComposer.drafts.get(id ?? '') ?? ''
      )
      __mockComposer.setDraft.mockImplementation(async (id: string | null, text: string) => {
        if (id === 'sess-w4') {
          paintEditor(editor, text)
          return true
        }
        __mockComposer.drafts.set(id ?? '', text)
        return true
      })
      return {
        editor,
        restore() {
          if (origGetDraft) __mockComposer.getDraft.mockImplementation(origGetDraft)
          if (origSetDraft) __mockComposer.setDraft.mockImplementation(origSetDraft)
        }
      }
    }

    it('drops a tracked quote after Ctrl+A + byte-identical paste, while keeping it if only the follow-up is pasted over', async () => {
      const h = createHarness()
      disposePlugin = h.dispose
      const { editor, restore } = mountDesktopComposer(h)
      try {
        await selectAndSettle(document.getElementById('w4-reply')!.firstChild!, 0, 15)
        await click(screen.getByRole('button', { name: 'Quote selected text' }))
        expect(readEditor(editor)).toBe('> Use stable API.\n\n')
        typeTail(editor, 'Follow up')
        await flushAsync(200)
        expect($quotesBySession.get()['sess-w4']).toHaveLength(1)

        const whole = document.createRange()
        whole.selectNodeContents(editor)
        window.getSelection()!.removeAllRanges()
        window.getSelection()!.addRange(whole)
        fireEvent.paste(editor)
        whole.deleteContents()
        const pastedFrag = document.createDocumentFragment()
        appendDesktopContents(pastedFrag, '> Use stable API.\n\nFollow up')
        whole.insertNode(pastedFrag)
        await flushAsync(1100)
        expect($quotesBySession.get()['sess-w4']).toBeUndefined()
        expect(screen.queryByRole('button', { name: /Remove quote/ })).toBeNull()
        expect(readEditor(editor)).toBe('> Use stable API.\n\nFollow up')

        // Control: byte-identical paste over ONLY "Follow up" keeps the quote tracked & removable.
        paintEditor(editor, '')
        await selectAndSettle(document.getElementById('w4-reply')!.firstChild!, 0, 15)
        await click(screen.getByRole('button', { name: 'Quote selected text' }))
        const followNode = typeTail(editor, 'Follow up')
        await flushAsync(200)

        const tailRange = document.createRange()
        tailRange.setStart(followNode, 0)
        tailRange.setEnd(followNode, followNode.length)
        window.getSelection()!.removeAllRanges()
        window.getSelection()!.addRange(tailRange)
        fireEvent.paste(editor)
        tailRange.deleteContents()
        tailRange.insertNode(document.createTextNode('Follow up'))
        await flushAsync(1100)
        expect($quotesBySession.get()['sess-w4']).toHaveLength(1)
        await click(screen.getByRole('button', { name: 'Remove quote: Use stable API.' }))
        expect(readEditor(editor)).toBe('Follow up')
      } finally {
        restore()
      }
    })

    it('never lets ArrowLeft or a prior keystroke authorize Remove on a queue-pencil repaint', async () => {
      const h = createHarness()
      disposePlugin = h.dispose
      const { editor, restore } = mountDesktopComposer(h)
      try {
        for (const priorKey of ['ArrowLeft', 'x']) {
          paintEditor(editor, '')
          await selectAndSettle(document.getElementById('w4-reply')!.firstChild!, 0, 15)
          await click(screen.getByRole('button', { name: 'Quote selected text' }))
          expect(readEditor(editor)).toBe('> Use stable API.\n\n')
          window.getSelection()!.removeAllRanges()
          fireEvent.keyDown(editor, { key: priorKey })
          if (priorKey === 'x') editor.append(document.createTextNode('x'))
          // Desktop beginQueuedEdit -> loadIntoComposer -> renderComposerContents (replaceChildren).
          paintEditor(editor, '> Use stable API.\n\nQueued instructions.')
          await click(screen.getByRole('button', { name: 'Remove quote: Use stable API.' }))
          expect(readEditor(editor)).toBe('> Use stable API.\n\nQueued instructions.')
          expect($quotesBySession.get()['sess-w4']).toBeUndefined()
        }
      } finally {
        restore()
      }
    })

    it('preserves punctuation on user-typed bare @file references across Remove, Clear all, and Quote, and fails closed on unfenceable refs', async () => {
      const h = createHarness()
      disposePlugin = h.dispose
      const { editor, restore } = mountDesktopComposer(h)
      try {
        await selectAndSettle(document.getElementById('w4-reply')!.firstChild!, 0, 15)
        await click(screen.getByRole('button', { name: 'Quote selected text' }))
        typeTail(editor, 'Check @file:report.md.')
        await flushAsync(200)
        await click(screen.getByRole('button', { name: 'Remove quote: Use stable API.' }))
        expect(readEditor(editor)).toBe('Check @file:`report.md`.')

        // Clear all + pre-existing bare reference on Quote append preserve punctuation.
        editor.replaceChildren(document.createTextNode('See @file:notes.md.'))
        await selectAndSettle(document.getElementById('w4-reply')!.firstChild!, 0, 15)
        await click(screen.getByRole('button', { name: 'Quote selected text' }))
        expect(readEditor(editor)).toBe('See @file:`notes.md`.\n\n> Use stable API.\n\n')

        await selectAndSettle(document.getElementById('w4-reply-2')!.firstChild!, 0, 15)
        await click(screen.getByRole('button', { name: 'Quote selected text' }))
        typeTail(editor, 'Tail @file:end.md!')
        await flushAsync(200)
        await click(screen.getByRole('button', { name: 'Clear all' }))
        expect(readEditor(editor)).toBe('See @file:`notes.md`.\n\nTail @file:`end.md`!')

        // Unfenceable `@file:.` -> Remove refuses destructive rewrite rather than stripping the period.
        paintEditor(editor, '')
        await selectAndSettle(document.getElementById('w4-reply')!.firstChild!, 0, 15)
        await click(screen.getByRole('button', { name: 'Quote selected text' }))
        typeTail(editor, 'Keep @file:.')
        await flushAsync(200)
        await click(screen.getByRole('button', { name: 'Remove quote: Use stable API.' }))
        expect(readEditor(editor)).toBe('> Use stable API.\n\nKeep @file:.')
      } finally {
        restore()
      }
    })

    it('keeps unrelated quotes tracked and removable after a mouse-clicked @file completion below or above the quote', async () => {
      const h = createHarness()
      disposePlugin = h.dispose
      const { editor, restore } = mountDesktopComposer(h)
      try {
        await selectAndSettle(document.getElementById('w4-reply')!.firstChild!, 0, 15)
        await click(screen.getByRole('button', { name: 'Quote selected text' }))
        const triggerText = typeTail(editor, '@rep')
        await flushAsync(300) // settle past 160ms debounce

        // Desktop replaceBeforeCaret replaces `@rep` in place with chip + space, emitting NO input event.
        const r = document.createRange()
        r.setStart(triggerText, 0)
        r.setEnd(triggerText, 4)
        r.deleteContents()
        const chipFrag = document.createDocumentFragment()
        chipFrag.append(makeChip('file', 'report.md'), document.createTextNode(' '))
        r.insertNode(chipFrag)

        await flushAsync(1100) // watchdog
        expect($quotesBySession.get()['sess-w4']).toHaveLength(1)
        await click(screen.getByRole('button', { name: 'Remove quote: Use stable API.' }))
        expect(readEditor(editor)).toBe('@file:`report.md` ')

        // Mouse-clicked `@file` completion ABOVE the quote shifts its offset and keeps it removable.
        paintEditor(editor, '')
        await selectAndSettle(document.getElementById('w4-reply')!.firstChild!, 0, 15)
        await click(screen.getByRole('button', { name: 'Quote selected text' }))
        const topTrigger = document.createTextNode('@rep')
        fireEvent(editor, new Event('beforeinput', { bubbles: true, cancelable: true }))
        editor.insertBefore(document.createElement('br'), editor.firstChild)
        editor.insertBefore(document.createElement('br'), editor.firstChild)
        editor.insertBefore(topTrigger, editor.firstChild)
        fireEvent.input(editor)
        await flushAsync(300)

        const rAbove = document.createRange()
        rAbove.setStart(topTrigger, 0)
        rAbove.setEnd(topTrigger, 4)
        rAbove.deleteContents()
        const chipAbove = document.createDocumentFragment()
        chipAbove.append(makeChip('file', 'report.md'), document.createTextNode(' '))
        rAbove.insertNode(chipAbove)

        await flushAsync(1100)
        expect($quotesBySession.get()['sess-w4']).toHaveLength(1)
        await click(screen.getByRole('button', { name: 'Remove quote: Use stable API.' }))
        expect(readEditor(editor)).toBe('@file:`report.md` ')
      } finally {
        restore()
      }
    })

    it('preserves @folder:.. in a quoted excerpt and fails closed on unfenceable references in the excerpt (W5-01)', async () => {
      const h = createHarness()
      disposePlugin = h.dispose
      const { editor, restore } = mountDesktopComposer(h)
      try {
        await selectAndSettle(document.getElementById('w5-parent-dir')!.firstChild!, 0, 14)
        await click(screen.getByRole('button', { name: 'Quote selected text' }))
        expect(readEditor(editor)).toBe('> Use @folder:`..`\n\n')
        expect($quotesBySession.get()['sess-w4']).toHaveLength(1)
        await click(screen.getByRole('button', { name: /Remove quote: Use @folder/ }))
        expect(readEditor(editor)).toBe('')

        // Unfenceable reference inside the selected excerpt must refuse to write rather than corrupt it.
        editor.replaceChildren(document.createTextNode('Existing draft'))
        await selectAndSettle(document.getElementById('w5-unfenceable')!.firstChild!, 0, 13)
        await click(screen.getByRole('button', { name: 'Quote selected text' }))
        expect(readEditor(editor)).toBe('Existing draft')
        expect($quotesBySession.get()['sess-w4']).toBeUndefined()
      } finally {
        restore()
      }
    })

    it('keeps quotes tracked after a workspace file attachment drop, while keeping plain text drops opaque (W5-04)', async () => {
      const h = createHarness()
      disposePlugin = h.dispose
      const { editor, restore } = mountDesktopComposer(h)
      try {
        await selectAndSettle(document.getElementById('w4-reply')!.firstChild!, 0, 15)
        await click(screen.getByRole('button', { name: 'Quote selected text' }))
        expect($quotesBySession.get()['sess-w4']).toHaveLength(1)

        // Workspace file drop (Desktop HERMES_PATHS_MIME) inserts chip in place outside the quote.
        const fileDrop = new Event('drop', { bubbles: true, cancelable: true })
        Object.defineProperty(fileDrop, 'dataTransfer', {
          value: { types: ['application/x-hermes-paths'], items: [] }
        })
        fireEvent(editor, fileDrop)
        editor.append(makeChip('file', 'report.md'), document.createTextNode(' '))
        await flushAsync(1100)
        expect($quotesBySession.get()['sess-w4']).toHaveLength(1)
        await click(screen.getByRole('button', { name: 'Remove quote: Use stable API.' }))
        expect(readEditor(editor)).toBe('@file:`report.md` ')

        // Plain text drop (no attachment MIME) stays opaque and drops quote tracking.
        paintEditor(editor, '')
        await selectAndSettle(document.getElementById('w4-reply')!.firstChild!, 0, 15)
        await click(screen.getByRole('button', { name: 'Quote selected text' }))
        const textDrop = new Event('drop', { bubbles: true, cancelable: true })
        Object.defineProperty(textDrop, 'dataTransfer', {
          value: { types: ['text/plain'], items: [{ kind: 'string' }] }
        })
        fireEvent(editor, textDrop)
        editor.append(document.createTextNode('dragged text'))
        await flushAsync(1100)
        expect($quotesBySession.get()['sess-w4']).toBeUndefined()
      } finally {
        restore()
      }
    })

    it('keeps the first quote tracked across a second quote when two bare reference rewrites surround a manual duplicate (W5-05)', async () => {
      const h = createHarness()
      disposePlugin = h.dispose
      const { editor, restore } = mountDesktopComposer(h)
      try {
        await selectAndSettle(document.getElementById('w4-reply')!.firstChild!, 0, 15)
        await click(screen.getByRole('button', { name: 'Quote selected text' }))
        expect($quotesBySession.get()['sess-w4']).toHaveLength(1)

        // Add bare `@file:one.md.` above the tracked quote without touching the quote node.
        fireEvent(editor, new Event('beforeinput', { bubbles: true, cancelable: true }))
        editor.insertBefore(document.createElement('br'), editor.firstChild)
        editor.insertBefore(document.createElement('br'), editor.firstChild)
        editor.insertBefore(document.createTextNode('@file:one.md.'), editor.firstChild)
        fireEvent.input(editor)

        // Add an identical manually-authored quote block and bare `@file:two.md.` below it.
        typeTail(editor, '> Use stable API.')
        editor.append(document.createElement('br'), document.createElement('br'))
        typeTail(editor, '@file:two.md.')
        await flushAsync(300)
        expect($quotesBySession.get()['sess-w4']).toHaveLength(1)

        // Now quote a second excerpt: both bare refs get fenced, and Quote 1 must survive unambiguously!
        await selectAndSettle(document.getElementById('w4-reply-2')!.firstChild!, 0, 15)
        await click(screen.getByRole('button', { name: 'Quote selected text' }))
        expect($quotesBySession.get()['sess-w4']).toHaveLength(2)

        // Removing Quote 1 must delete ONLY Quote 1 and preserve both fenced refs, the manual duplicate, and Quote 2.
        await click(screen.getByRole('button', { name: 'Remove quote: Use stable API.' }))
        expect(readEditor(editor)).toBe(
          '@file:`one.md`.\n\n> Use stable API.\n\n@file:`two.md`.\n\n> Second excerpt.\n\n'
        )
        expect($quotesBySession.get()['sess-w4']).toHaveLength(1)

        // W6-02 variants: trailing spaces after final ref AND unpunctuated all-3-delimiter ref stay exact.
        for (const tailRef of ['@file:two.md.  ', '@file:a`b"c\'']) {
          paintEditor(editor, '')
          await selectAndSettle(document.getElementById('w4-reply')!.firstChild!, 0, 15)
          await click(screen.getByRole('button', { name: 'Quote selected text' }))
          fireEvent(editor, new Event('beforeinput', { bubbles: true, cancelable: true }))
          editor.insertBefore(document.createElement('br'), editor.firstChild)
          editor.insertBefore(document.createElement('br'), editor.firstChild)
          editor.insertBefore(document.createTextNode('@file:one.md.'), editor.firstChild)
          fireEvent.input(editor)
          typeTail(editor, '> Use stable API.')
          editor.append(document.createElement('br'), document.createElement('br'))
          typeTail(editor, tailRef)
          await flushAsync(300)

          await selectAndSettle(document.getElementById('w4-reply-2')!.firstChild!, 0, 15)
          await click(screen.getByRole('button', { name: 'Quote selected text' }))
          expect($quotesBySession.get()['sess-w4']).toHaveLength(2)
        }
      } finally {
        restore()
      }
    })

    it('refuses to introduce @terminal: directives from a quoted excerpt while preserving existing @terminal: chips in the draft (W6-01)', async () => {
      const h = createHarness()
      disposePlugin = h.dispose
      const { editor, restore } = mountDesktopComposer(h)
      try {
        // 1. Missing or colliding @terminal: label in the selected excerpt fails closed without touching the draft.
        paintEditor(editor, 'Please explain')
        await selectAndSettle(document.getElementById('w6-terminal-ref')!.firstChild!, 0, 30)
        await click(screen.getByRole('button', { name: 'Quote selected text' }))
        expect(readEditor(editor)).toBe('Please explain')
        expect($quotesBySession.get()['sess-w4']).toBeUndefined()

        // 2. Existing @terminal: chip in the user's draft is preserved untouched when quoting a normal excerpt.
        paintEditor(editor, 'Check @terminal:`live:1-2`')
        await selectAndSettle(document.getElementById('w4-reply')!.firstChild!, 0, 15)
        await click(screen.getByRole('button', { name: 'Quote selected text' }))
        expect(readEditor(editor)).toBe('Check @terminal:`live:1-2`\n\n> Use stable API.\n\n')
        expect($quotesBySession.get()['sess-w4']).toHaveLength(1)

        await click(screen.getByRole('button', { name: 'Remove quote: Use stable API.' }))
        expect(readEditor(editor)).toBe('Check @terminal:`live:1-2`')
      } finally {
        restore()
      }
    })
  })

  it('drops unanchored fallback spans on byte-identical paste and ignores ArrowLeft before an unobserved repaint', async () => {
    const h = createHarness()
    disposePlugin = h.dispose
    render(
      <>
        <MainSurface h={h} replyId="fb-w4" text="Use stable API." />
        <div contentEditable="true" id="fb-editor" suppressContentEditableWarning />
      </>
    )

    // Byte-identical paste in Mode 2 (no DOM editor inside MainSurface).
    await selectAndSettle(document.getElementById('fb-w4')!.firstChild!, 0, 15)
    await click(screen.getByRole('button', { name: 'Quote selected text' }))
    const same = __mockComposer.drafts.get('sess-main')!
    userTypes('sess-main', same, { opaque: true })
    await flushAsync(1100)
    expect($quotesBySession.get()['sess-main']).toBeUndefined()

    // ArrowLeft must NOT record a local hint that authorizes a subsequent unobserved repaint.
    __mockComposer.drafts.set('sess-main', '')
    await selectAndSettle(document.getElementById('fb-w4')!.firstChild!, 0, 15)
    await click(screen.getByRole('button', { name: 'Quote selected text' }))
    fireEvent.keyDown(document.getElementById('fb-editor')!, { key: 'ArrowLeft' })
    __mockComposer.drafts.set('sess-main', '> Use stable API.\n\nQueued prompt.')
    await flushAsync(1100)
    expect($quotesBySession.get()['sess-main']).toBeUndefined()
  })

  it('quotes into a popped-out composer (host re-parented to document.body)', async () => {
    const h = createHarness()
    disposePlugin = h.dispose
    const top = h.composerTop()

    // Desktop: the transcript keeps `data-chat-surface` + `data-composer-surface-id`, while the
    // floating composer host moves to <body> stamped with `data-composer-owner` and
    // `data-floating-composer-target` (floating-surface.tsx).
    const floatingHost = document.createElement('div')
    floatingHost.setAttribute('data-composer-owner', 'surface-1')
    floatingHost.setAttribute('data-floating-composer-target', 'main')
    document.body.appendChild(floatingHost)

    render(
      <div data-chat-surface="" data-composer-surface-id="surface-1" data-composer-target="main">
        <div data-role="assistant">
          <p id="floating-reply">Floating composers still quote.</p>
        </div>
      </div>
    )
    render(
      <MockComposerSessionProvider value={{ sessionId: 'sess-float', storedSessionId: 'sess-float' }}>
        {top.render!()}
      </MockComposerSessionProvider>,
      { container: floatingHost }
    )

    await selectAndSettle(document.getElementById('floating-reply')!.firstChild!, 0, 8)
    expect($activeSelection.get()?.ownerKey).toBe('sess-float')
    await click(screen.getByRole('button', { name: 'Quote selected text' }))
    expect(__mockComposer.drafts.get('sess-float')).toBe('> Floating\n\n')
    floatingHost.remove()
  })

  it('never elects a hidden keep-alive composer as popover host', () => {
    const h = createHarness()
    disposePlugin = h.dispose
    const top = h.composerTop()

    render(
      <>
        <div data-pane-hidden="">
          <div data-composer-target="tile:hidden" data-testid="hidden-composer">
            <MockComposerSessionProvider value={{ sessionId: 'sess-H', storedSessionId: 'sess-H' }}>
              {top.render!()}
            </MockComposerSessionProvider>
          </div>
        </div>
        <div data-composer-target="main" data-testid="visible-composer">
          <MockComposerSessionProvider value={{ sessionId: 'sess-V', storedSessionId: 'sess-V' }}>
            {top.render!()}
          </MockComposerSessionProvider>
        </div>
      </>
    )

    expect($popoverHostToken.get()).not.toBeNull()
    expect(screen.getByTestId('visible-composer').querySelector('[data-quickquote-probe]')).not.toBeNull()
    expect(screen.getByTestId('hidden-composer').querySelector('[data-quickquote-probe]')).toBeNull()
  })

  it('copies formatted quote via SDK writeClipboardText and supports Settings updates + Polish i18n', async () => {
    const h = createHarness()
    disposePlugin = h.dispose
    const settingsPage = h.settingsPages[0]!

    act(() => {
      __mockLocale.set('pl')
    })

    render(
      <>
        <MainSurface h={h} replyId="reply-pl" text="Zaznacz ten konkretny fragment." />
        <div data-testid="settings">{settingsPage.render()}</div>
      </>
    )

    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Znacznik (<quote>)' }))
    })
    expect(h.storageMap.get('settings.v1')).toMatchObject({ style: 'xml' })
    expect(screen.getByTestId('settings').querySelector('[data-quickquote-preview="prose"]')?.textContent).toContain(
      '<quote>'
    )

    await selectAndSettle(document.getElementById('reply-pl')!.firstChild!, 0, 11)
    expect(screen.getByRole('button', { name: 'Cytuj zaznaczony tekst' })).toBeTruthy()

    await click(screen.getByRole('button', { name: 'Kopiuj jako cytat' }))

    expect(writeClipboardText).toHaveBeenCalledWith('<quote>\nZaznacz ten\n</quote>')
    expect(screen.getByRole('button', { name: 'Skopiowano' })).toBeTruthy()
  })

  it('rebuilds palette/keybind/settings labels when the app language changes', () => {
    const h = createHarness()
    disposePlugin = h.dispose
    const labelOf = (id: string) =>
      (h.contributions.find((c) => c.area === PALETTE_AREA && (c.data as PaletteContribution).id === id)
        ?.data as PaletteContribution | undefined)?.label

    expect(labelOf('quickquote.quoteSelection')).toBe('Quick Quote: Quote selected text')
    act(() => h.setLocale('pl'))
    expect(labelOf('quickquote.quoteSelection')).toBe('Quick Quote: Cytuj zaznaczony tekst')
    expect(h.contributions.filter((c) => c.area === PALETTE_AREA)).toHaveLength(3)
    expect(h.contributions.filter((c) => c.area === KEYBINDS_AREA)).toHaveLength(1)
    expect(h.settingsPages).toHaveLength(1)
  })

  it('hides the composer strip immediately when toggled off in Settings', async () => {
    const h = createHarness()
    disposePlugin = h.dispose
    const settingsPage = h.settingsPages[0]!

    render(
      <>
        <MainSurface h={h} replyId="toggle-msg" text="Toggleable strip preview." />
        <div data-testid="settings">{settingsPage.render()}</div>
      </>
    )

    await selectAndSettle(document.getElementById('toggle-msg')!.firstChild!, 0, 16)
    await click(screen.getByRole('button', { name: 'Quote selected text' }))
    expect(document.querySelector('[data-quickquote-ui="composer-strip"]')).not.toBeNull()

    act(() => {
      fireEvent.click(screen.getByRole('checkbox', { name: 'Show quote strip above composer' }))
    })
    expect(document.querySelector('[data-quickquote-ui="composer-strip"]')).toBeNull()
  })

  it('prunes tracked quotes after a turn starts (message.start) and the composer was cleared', async () => {
    const h = createHarness()
    disposePlugin = h.dispose
    render(<MainSurface h={h} replyId="msg-send" text="Ship clean code." />)

    await selectAndSettle(document.getElementById('msg-send')!.firstChild!, 0, 15)
    await click(screen.getByRole('button', { name: 'Quote selected text' }))
    expect($quotesBySession.get()['sess-main']).toHaveLength(1)

    __mockComposer.drafts.set('sess-main', '')
    act(() => {
      h.emitGatewayEvent({ type: 'message.start', session_id: 'sess-main' })
    })
    await flushAsync(200)

    expect($quotesBySession.get()['sess-main']).toBeUndefined()
  })

  it('keeps tracked quotes the user left intact when other draft text changes', async () => {
    const h = createHarness()
    disposePlugin = h.dispose
    render(<MainSurface h={h} replyId="keep" text="Keep this exact excerpt." />)

    await selectAndSettle(document.getElementById('keep')!.firstChild!, 0, 9)
    await click(screen.getByRole('button', { name: 'Quote selected text' }))

    userTypes('sess-main', `${__mockComposer.drafts.get('sess-main')}My follow-up`)
    act(() => {
      h.emitGatewayEvent({ type: 'message.start', session_id: 'other' })
    })
    await flushAsync(200)
    expect($quotesBySession.get()['sess-main']).toHaveLength(1)
  })

  it('cleans up all state and listeners on dispose', () => {
    const h = createHarness()
    const spy = vi.spyOn(document, 'removeEventListener')
    h.dispose()
    disposePlugin = null

    expect(spy).toHaveBeenCalled()
    expect($activeSelection.get()).toBeNull()
    expect($quotesBySession.get()).toEqual({})
    spy.mockRestore()
  })
})
