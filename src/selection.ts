export type QuoteSourceScope = 'assistant' | 'all'

export interface SelectionAnchorRect {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
  readonly preferredSide: 'top' | 'bottom'
}

export interface CapturedSelection {
  readonly text: string
  readonly role: 'assistant' | 'user'
  readonly sessionTarget: string | null
  readonly composerTarget: string | null
  /** Desktop's id of the chat surface (ChatView) the selection is in, when it exposes one. */
  readonly surfaceId: string | null
  readonly isCode: boolean
  readonly codeLanguage: string | null
  readonly anchor: SelectionAnchorRect
  /** Stable across scroll/reposition so Popover updates position without remounting. */
  readonly selectionKey: string
  /** Includes viewport coordinates for change detection during reposition. */
  readonly anchorKey: string
  /**
   * Strip key of the composer that owned this thread when the selection was
   * captured (set by `bindSelectionOwner`). A quote is only ever written to
   * that same session; an unbound selection is never quoted.
   */
  readonly ownerKey?: string
}

const POPOVER_CLEARANCE_TOP_PX = 64
const MIN_SELECTION_CHARS = 1
const CLIP_OVERFLOW_RE = /auto|scroll|hidden|clip/

function asElement(node: Node | null): Element | null {
  if (!node) return null
  if (node.nodeType === 1) return node as Element
  return node.parentElement
}

function isEditableElement(el: Element | null): boolean {
  if (!el) return false
  if (el.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""], [role="textbox"]')) {
    return true
  }
  return false
}

function isInsideQuickQuoteUi(el: Element | null): boolean {
  return Boolean(el?.closest('[data-quickquote-ui]'))
}

function findMessageRoot(el: Element | null, scope: QuoteSourceScope): {
  root: Element
  role: 'assistant' | 'user'
} | null {
  if (!el) return null
  const selector = scope === 'all' ? '[data-role="assistant"], [data-role="user"]' : '[data-role="assistant"]'
  const root = el.closest(selector)
  if (!root) return null
  const roleAttr = root.getAttribute('data-role')
  if (roleAttr !== 'assistant' && roleAttr !== 'user') return null
  return { root, role: roleAttr }
}

/**
 * Resolve the effective end element of a DOM Range.
 * When Chromium ends a triple-click or paragraph-end drag at offset `0` of the
 * next sibling element, walk back to the last preceding leaf inside the range
 * so valid assistant selections are never falsely rejected.
 */
function resolveEffectiveEndElement(range: Range): Element | null {
  if (range.endOffset > 0) {
    if (range.endContainer.nodeType === 1) {
      const child = range.endContainer.childNodes[range.endOffset - 1] ?? range.endContainer
      return asElement(child)
    }
    return asElement(range.endContainer)
  }

  // endOffset === 0: step back to the previous node before `endContainer`
  // without crossing `startContainer`.
  let cursor: Node | null = range.endContainer
  while (cursor && cursor !== range.commonAncestorContainer) {
    if (cursor.previousSibling) {
      let leaf: Node = cursor.previousSibling
      while (leaf.lastChild) {
        leaf = leaf.lastChild
      }
      if (leaf === range.startContainer || range.intersectsNode(leaf)) {
        return asElement(leaf)
      }
      return asElement(leaf)
    }
    cursor = cursor.parentNode
  }

  return asElement(range.endContainer)
}

/**
 * Resolve the effective start element of a DOM Range.
 */
function resolveEffectiveStartElement(range: Range): Element | null {
  if (range.startContainer.nodeType === 1 && range.startOffset < range.startContainer.childNodes.length) {
    return asElement(range.startContainer.childNodes[range.startOffset] ?? range.startContainer)
  }
  return asElement(range.startContainer)
}

/**
 * Resolve which session's composer owns the chat surface containing `el`.
 * Uses Hermes's documented `data-chat-surface` + `data-composer-target` contract:
 *  - `tile:<storedSessionId>` → returns `<storedSessionId>`
 *  - `main` → returns `null` (caller resolves via `host.state`)
 */
export function resolveSessionTargetFromElement(el: Element | null): {
  sessionTarget: string | null
  composerTarget: string | null
} {
  const surface = el?.closest('[data-chat-surface]') as HTMLElement | null
  if (!surface) {
    return { sessionTarget: null, composerTarget: null }
  }
  const rawTarget = surface.getAttribute('data-composer-target')
  if (!rawTarget) {
    return { sessionTarget: null, composerTarget: null }
  }
  if (rawTarget.startsWith('tile:')) {
    const id = rawTarget.slice('tile:'.length).trim()
    return { sessionTarget: id || null, composerTarget: rawTarget }
  }
  return { sessionTarget: null, composerTarget: rawTarget }
}

/**
 * Detect whether the selection lies entirely inside a `<pre>` code block and
 * extract a best-effort language hint (`language-*` class or `data-language`).
 */
export function detectCodeContext(range: Range): {
  isCode: boolean
  codeLanguage: string | null
} {
  const startEl = resolveEffectiveStartElement(range)
  const endEl = resolveEffectiveEndElement(range)
  const startPre = startEl?.closest('pre') ?? null
  const endPre = endEl?.closest('pre') ?? null

  if (!startPre || startPre !== endPre) {
    return { isCode: false, codeLanguage: null }
  }

  const codeEl = startEl?.closest('code') ?? startPre.querySelector('code')
  const candidates = [codeEl, startPre, startPre.parentElement]

  for (const node of candidates) {
    if (!node) continue
    const dataLang = node.getAttribute('data-language') || node.getAttribute('data-lang')
    if (dataLang && dataLang.trim()) {
      return { isCode: true, codeLanguage: dataLang.trim().toLowerCase() }
    }
    const cls = node.getAttribute('class') ?? ''
    const match = cls.match(/\blanguage-([a-zA-Z0-9_+#.-]+)/)
    if (match?.[1]) {
      return { isCode: true, codeLanguage: match[1].toLowerCase() }
    }
  }

  return { isCode: true, codeLanguage: null }
}

interface ClipBounds {
  left: number
  top: number
  right: number
  bottom: number
}

/**
 * Intersect the viewport with every clipping/scrolling ancestor of `el` so a
 * selection scrolled out of an inner transcript or code scroller is treated as
 * invisible rather than leaving a floating popover dangling over headers.
 */
function computeVisibleClipBounds(
  el: Element | null,
  viewport: { width: number; height: number }
): ClipBounds {
  let left = 0
  let top = 0
  let right = viewport.width
  let bottom = viewport.height

  if (!el || typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') {
    return { left, top, right, bottom }
  }

  let cur: Element | null = el.parentElement
  while (cur && cur !== document.body && cur !== document.documentElement) {
    const style = window.getComputedStyle(cur)
    const clipsX = CLIP_OVERFLOW_RE.test(style.overflowX || style.overflow || '')
    const clipsY = CLIP_OVERFLOW_RE.test(style.overflowY || style.overflow || '')
    if (clipsX || clipsY) {
      const rect = cur.getBoundingClientRect()
      // Skip unmeasured layout boxes (e.g. jsdom elements with 0x0 default rects).
      if (rect.width > 0 && rect.height > 0) {
        if (clipsX) {
          left = Math.max(left, rect.left)
          right = Math.min(right, rect.right)
        }
        if (clipsY) {
          top = Math.max(top, rect.top)
          bottom = Math.min(bottom, rect.bottom)
        }
      }
    }
    cur = cur.parentElement
  }

  return { left, top, right, bottom }
}

/**
 * Compute a viewport-and-clip-clamped anchor rectangle for the selected range.
 * Prefers the first visible client rect (top of selection, matching ChatGPT's
 * calm top-centered anchor) and flips to `bottom` when too close to the top bar.
 */
export function computeAnchorRect(
  range: Range,
  viewport: { width: number; height: number },
  clipElement?: Element | null
): SelectionAnchorRect | null {
  const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 || r.height > 0)
  const primary = rects[0] ?? range.getBoundingClientRect()

  if (!primary || (primary.width === 0 && primary.height === 0)) {
    return null
  }

  const clip = computeVisibleClipBounds(clipElement ?? asElement(range.startContainer), viewport)
  if (clip.right <= clip.left || clip.bottom <= clip.top) {
    return null
  }

  // Find the first client rect that actually intersects the visible clip region.
  const visibleRect = rects.find(
    (r) =>
      r.bottom > clip.top + 1 &&
      r.top < clip.bottom - 1 &&
      r.right > clip.left + 1 &&
      r.left < clip.right - 1
  )

  if (!visibleRect) {
    // Fallback check against bounding rect only when getClientRects() returned empty.
    if (rects.length > 0) return null
    const bounds = range.getBoundingClientRect()
    if (
      bounds.bottom <= clip.top + 1 ||
      bounds.top >= clip.bottom - 1 ||
      bounds.right <= clip.left + 1 ||
      bounds.left >= clip.right - 1
    ) {
      return null
    }
  }

  const target = visibleRect ?? primary
  const clampedLeft = Math.max(clip.left + 8, Math.min(clip.right - 8, target.left))
  const clampedRight = Math.max(clampedLeft + 1, Math.min(clip.right - 8, target.right))
  const clampedTop = Math.max(clip.top + 4, Math.min(clip.bottom - 4, target.top))
  const clampedBottom = Math.max(clampedTop + 1, Math.min(clip.bottom - 4, target.bottom))

  const preferredSide: 'top' | 'bottom' = clampedTop < POPOVER_CLEARANCE_TOP_PX ? 'bottom' : 'top'

  return {
    left: Math.round(clampedLeft),
    top: Math.round(clampedTop),
    width: Math.round(clampedRight - clampedLeft),
    height: Math.round(clampedBottom - clampedTop),
    preferredSide
  }
}

/**
 * Inspect a browser `Selection` and return a normalized `CapturedSelection` when
 * the selection qualifies for Quick Quote, or `null` otherwise.
 */
export function captureValidSelection(
  selection: Selection | null,
  scope: QuoteSourceScope,
  viewport: { width: number; height: number } = {
    width: typeof window !== 'undefined' ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' ? window.innerHeight : 800
  }
): CapturedSelection | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    return null
  }

  const rawText = selection.toString()
  if (rawText.trim().length < MIN_SELECTION_CHARS) {
    return null
  }

  let range: Range
  try {
    range = selection.getRangeAt(0)
  } catch {
    return null
  }

  const startEl = resolveEffectiveStartElement(range)
  const endEl = resolveEffectiveEndElement(range)
  const commonEl = asElement(range.commonAncestorContainer)

  if (
    isEditableElement(startEl) ||
    isEditableElement(endEl) ||
    isEditableElement(commonEl) ||
    isInsideQuickQuoteUi(startEl) ||
    isInsideQuickQuoteUi(endEl)
  ) {
    return null
  }

  const startMsg = findMessageRoot(startEl, scope)
  const endMsg = findMessageRoot(endEl, scope)

  // Require both normalized endpoints to live inside the SAME qualifying message
  // root so dragging from assistant A across a user prompt into assistant B
  // never leaks excluded messages into an assistant-only quote.
  if (!startMsg || !endMsg || startMsg.root !== endMsg.root) {
    return null
  }

  // Require a verified Hermes chat surface (rejects detached portals / shadow hosts).
  const startSurface = startMsg.root.closest('[data-chat-surface]')
  if (!startSurface) {
    return null
  }

  // If selection starts and ends inside a button/action bar footer, skip.
  if (startEl?.closest('button') && endEl?.closest('button') && startEl.closest('button') === endEl.closest('button')) {
    return null
  }

  const anchor = computeAnchorRect(range, viewport, startMsg.root)
  if (!anchor) {
    return null
  }

  const { sessionTarget, composerTarget } = resolveSessionTargetFromElement(startMsg.root)
  if (!composerTarget) {
    return null
  }
  const { isCode, codeLanguage } = detectCodeContext(range)

  // Stable key independent of scroll coordinates so Radix Popover repositions
  // smoothly without remounting and replaying its entrance animation.
  const selectionKey = `${composerTarget}|${startMsg.role}|${isCode ? 'c' : 'p'}|${rawText.length}|${rawText.slice(0, 64)}`
  const anchorKey = `${anchor.left}:${anchor.top}:${anchor.width}:${anchor.height}:${anchor.preferredSide}`

  return {
    text: rawText,
    role: startMsg.role,
    sessionTarget,
    composerTarget,
    surfaceId: startSurface.getAttribute('data-composer-surface-id') || null,
    isCode,
    codeLanguage,
    anchor,
    selectionKey,
    anchorKey
  }
}

/** Desktop stamps the composer host with its ChatView's surface id, docked or floating. */
export function composerSurfaceIdOf(el: HTMLElement | null): string | null {
  return (
    el?.closest('[data-composer-owner]')?.getAttribute('data-composer-owner') ??
    el?.closest('[data-composer-surface-id]')?.getAttribute('data-composer-surface-id') ??
    null
  )
}

/** `main` / `tile:<id>` of this composer; a floating host carries it as `data-floating-composer-target`. */
export function composerTargetOf(el: HTMLElement | null): string | null {
  return (
    el?.closest('[data-floating-composer-target]')?.getAttribute('data-floating-composer-target') ??
    el?.closest('[data-composer-target]')?.getAttribute('data-composer-target') ??
    null
  )
}
