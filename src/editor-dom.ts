import { isLineBoundedAt } from './format'

export interface EditorSegment {
  readonly node: Node
  readonly start: number
  readonly end: number
  readonly text: string
  readonly kind: 'text' | 'ref' | 'br' | 'block-break'
}

export interface AnchoredNode {
  readonly node: Node
  readonly expectedText: string
  readonly kind: EditorSegment['kind']
}

/**
 * Live DOM identity of a quote block painted by Desktop's composer
 * (`renderComposerContents`).
 *
 * Full repaints (queue-prompt edit, undo/redo, history browse, session switch,
 * Ctrl+A paste) call `replaceChildren()` or `Range.deleteContents()`, detaching
 * these nodes even when the serialized text is byte-for-byte identical.
 * Unrelated local edits (typing, Shift+Enter, Backspace, mouse-clicked `@file`
 * completions via `replaceBeforeCaret`) leave them connected and unchanged.
 */
export interface DomSpanAnchor {
  readonly editor: HTMLElement
  readonly nodes: readonly AnchoredNode[]
  /** Set in capture phase if a pre-edit selection/undo/drop targeted this span. */
  invalidated: boolean
}

export interface CharRange {
  readonly start: number
  readonly end: number
}

const EDITOR_SELECTOR = '[contenteditable="true"]'
const MESSAGE_ANCESTOR_SELECTOR = '[data-role], [data-message-id]'
const COMPOSER_ROOT_SELECTOR = '[data-composer-owner], [data-composer-surface-id], [data-composer-target]'

/**
 * Locate the unique composer contentEditable belonging to the same composer
 * surface as `marker` (our own hidden span in `COMPOSER_AREAS.top`).
 * Returns null when no unique editor can be established (never guesses across
 * panes or grabs a thread message edit box).
 */
export function findComposerEditor(marker: HTMLElement | null): HTMLElement | null {
  if (!marker || !marker.isConnected) return null

  const pickUnique = (root: Element | null): HTMLElement | null => {
    if (!root) return null
    const all = Array.from(root.querySelectorAll<HTMLElement>(EDITOR_SELECTOR)).filter(
      (el) => !el.closest(MESSAGE_ANCESTOR_SELECTOR)
    )
    if (all.length === 1) return all[0]!
    if (all.length > 1) {
      const textboxes = all.filter((el) => el.getAttribute('role') === 'textbox')
      if (textboxes.length === 1) return textboxes[0]!
    }
    return null
  }

  return pickUnique(marker.closest('form')) ?? pickUnique(marker.closest(COMPOSER_ROOT_SELECTOR))
}

/**
 * Walk a composer contentEditable into its serialized segments, mirroring
 * Desktop's `composerPlainText` (`apps/desktop/src/app/chat/composer/rich-editor.ts`).
 */
export function walkEditorSegments(editor: HTMLElement): EditorSegment[] {
  const out: EditorSegment[] = []
  let pos = 0

  const visit = (node: Node, isRoot: boolean): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent || ''
      if (text.length > 0) {
        out.push({ node, start: pos, end: pos + text.length, text, kind: 'text' })
        pos += text.length
      }
      return
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return

    const el = node as HTMLElement
    if (el.dataset.refText) {
      const text = el.dataset.refText
      out.push({ node: el, start: pos, end: pos + text.length, text, kind: 'ref' })
      pos += text.length
      return
    }

    // Empty-editor placeholder <br> (Desktop rich-editor.ts `composerPlainText`).
    if (isRoot && el.childNodes.length === 1 && el.firstChild?.nodeName === 'BR') {
      return
    }

    if (el.tagName === 'BR') {
      out.push({ node: el, start: pos, end: pos + 1, text: '\n', kind: 'br' })
      pos += 1
      return
    }

    const beforeLen = pos
    for (const child of Array.from(node.childNodes)) {
      visit(child, false)
    }

    const block = el.tagName === 'DIV' || el.tagName === 'P'
    if (block && !isRoot && pos > beforeLen) {
      out.push({ node: el, start: pos, end: pos + 1, text: '\n', kind: 'block-break' })
      pos += 1
    }
  }

  visit(editor, true)
  return out
}

/** Plain text of `editor`, matching Desktop's `composerPlainText`. */
export function serializeEditor(editor: HTMLElement): string {
  return walkEditorSegments(editor)
    .map((seg) => seg.text)
    .join('')
}

/**
 * Capture the exact contiguous DOM segments owning `[start, start + block.length)`
 * right after our plugin painted `draft`. Returns null unless the editor's live
 * text equals `draft` and the span begins and ends cleanly on segment boundaries.
 */
export function captureDomAnchor(
  editor: HTMLElement | null,
  draft: string,
  start: number,
  block: string
): DomSpanAnchor | null {
  if (!editor || !editor.isConnected || !block) return null

  const segments = walkEditorSegments(editor)
  if (segments.map((s) => s.text).join('') !== draft) return null

  const end = start + block.length
  const owned = segments.filter((s) => s.end > start && s.start < end)
  if (owned.length === 0) return null
  if (owned[0]!.start !== start || owned[owned.length - 1]!.end !== end) return null
  if (owned.map((s) => s.text).join('') !== block) return null

  return {
    editor,
    nodes: owned.map((s) => ({ node: s.node, expectedText: s.text, kind: s.kind })),
    invalidated: false
  }
}

/** Locate an anchor's current character span inside a pre-walked segment list, or null if broken. */
export function locateAnchorInSegments(anchor: DomSpanAnchor, segments: readonly EditorSegment[]): CharRange | null {
  if (anchor.invalidated || anchor.nodes.length === 0) return null
  const first = anchor.nodes[0]!
  const idx0 = segments.findIndex((s) => s.node === first.node && s.kind === first.kind)
  if (idx0 === -1) return null

  for (let i = 0; i < anchor.nodes.length; i += 1) {
    const seg = segments[idx0 + i]
    const exp = anchor.nodes[i]!
    if (!seg || seg.node !== exp.node || seg.kind !== exp.kind || seg.text !== exp.expectedText) {
      return null
    }
  }

  return {
    start: segments[idx0]!.start,
    end: segments[idx0 + anchor.nodes.length - 1]!.end
  }
}

/**
 * Verify that `anchor`'s original DOM nodes are still intact, contiguous,
 * uninvalidated, and line-bounded in `expectedEditor` matching `draft`.
 * Returns the quote's exact current character offset, or null if ownership is lost.
 */
export function resolveDomAnchor(
  anchor: DomSpanAnchor,
  draft: string,
  expectedEditor: HTMLElement | null,
  block: string
): number | null {
  if (anchor.invalidated || !anchor.editor.isConnected) return null
  if (!expectedEditor || expectedEditor !== anchor.editor) return null

  const segments = walkEditorSegments(anchor.editor)
  if (segments.map((s) => s.text).join('') !== draft) return null

  const range = locateAnchorInSegments(anchor, segments)
  if (!range || range.end - range.start !== block.length) return null
  if (!isLineBoundedAt(draft, range.start, block)) return null

  return range.start
}

/** Map one DOM `(container, offset)` inside `editor` to its serialized plain-text offset. */
function offsetInEditor(editor: HTMLElement, target: Node, targetOffset: number): number | null {
  if (target !== editor && !editor.contains(target)) return null
  let pos = 0
  let found: number | null = null

  const visit = (node: Node, isRoot: boolean): boolean => {
    if (node.nodeType === Node.TEXT_NODE) {
      const len = (node.textContent || '').length
      if (node === target) {
        found = pos + Math.max(0, Math.min(targetOffset, len))
        return true
      }
      pos += len
      return false
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return false

    const el = node as HTMLElement
    if (el.dataset.refText) {
      const len = el.dataset.refText.length
      if (node === target) {
        found = targetOffset <= 0 ? pos : pos + len
        return true
      }
      if (el.contains(target)) {
        // Endpoint inside an atomic chip cannot be positioned safely → fail closed.
        return true
      }
      pos += len
      return false
    }

    if (isRoot && el.childNodes.length === 1 && el.firstChild?.nodeName === 'BR') {
      if (node === target || el.contains(target)) {
        found = 0
        return true
      }
      return false
    }

    if (el.tagName === 'BR') {
      if (node === target) {
        found = targetOffset <= 0 ? pos : pos + 1
        return true
      }
      pos += 1
      return false
    }

    const beforeLen = pos
    const children = el.childNodes
    for (let i = 0; i < children.length; i += 1) {
      if (node === target && i === targetOffset) {
        found = pos
        return true
      }
      if (visit(children[i]!, false)) return true
    }
    if (node === target && targetOffset >= children.length) {
      found = pos
      return true
    }

    const block = el.tagName === 'DIV' || el.tagName === 'P'
    if (block && !isRoot && pos > beforeLen) {
      pos += 1
    }
    return false
  }

  visit(editor, true)
  return found
}

/**
 * Serialized character intervals of every non-collapsed selection range inside
 * `editor`. Returns `[]` for a collapsed/absent selection, or `null` when a
 * non-collapsed selection inside/touching `editor` cannot be mapped cleanly
 * (callers fail closed and invalidate all anchors on `editor`).
 */
export function selectionOffsetsInEditor(editor: HTMLElement, selection: Selection | null): CharRange[] | null {
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return []

  const ranges: CharRange[] = []
  for (let i = 0; i < selection.rangeCount; i += 1) {
    const range = selection.getRangeAt(i)
    if (range.collapsed) continue

    const start = offsetInEditor(editor, range.startContainer, range.startOffset)
    const end = offsetInEditor(editor, range.endContainer, range.endOffset)
    if (start === null || end === null || end < start) return null
    if (end > start) ranges.push({ start, end })
  }
  return ranges
}
