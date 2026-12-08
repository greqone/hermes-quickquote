import { afterEach, describe, expect, it } from 'vitest'

import {
  captureDomAnchor,
  findComposerEditor,
  resolveDomAnchor,
  selectionOffsetsInEditor,
  serializeEditor,
  walkEditorSegments
} from '../src/editor-dom'

function mountEditor(html?: string): HTMLDivElement {
  const editor = document.createElement('div')
  editor.setAttribute('contenteditable', 'true')
  editor.setAttribute('role', 'textbox')
  if (html !== undefined) editor.innerHTML = html
  document.body.appendChild(editor)
  return editor
}

/** Paint `text` with Desktop's exact `<br>` + chip semantics. */
function renderLines(editor: HTMLElement, text: string): void {
  editor.replaceChildren()
  const lines = text.split('\n')
  lines.forEach((line, i) => {
    if (i > 0) editor.append(document.createElement('br'))
    if (line) editor.append(document.createTextNode(line))
  })
}

afterEach(() => {
  document.body.innerHTML = ''
  window.getSelection()?.removeAllRanges()
})

describe('walkEditorSegments / serializeEditor', () => {
  it('mirrors Desktop composerPlainText across text, br, chips, placeholder br, and block wrappers', () => {
    const editor = mountEditor()
    editor.append(document.createElement('br'))
    expect(serializeEditor(editor)).toBe('')

    editor.replaceChildren()
    const chip = document.createElement('span')
    chip.contentEditable = 'false'
    chip.dataset.refText = '@file:`report.md`'
    chip.textContent = 'report.md'
    editor.append(document.createTextNode('> Review '), chip, document.createTextNode('.'), document.createElement('br'))

    const div = document.createElement('div')
    div.textContent = 'Next line'
    editor.append(div)

    expect(serializeEditor(editor)).toBe('> Review @file:`report.md`.\nNext line\n')
    const segs = walkEditorSegments(editor)
    expect(segs.map((s) => s.kind)).toEqual(['text', 'ref', 'text', 'br', 'text', 'block-break'])
  })
})

describe('captureDomAnchor / resolveDomAnchor', () => {
  it('tracks live DOM nodes across typing below and above, shifting offsets automatically', () => {
    const editor = mountEditor()
    renderLines(editor, '> Use stable API.\n\n')
    const anchor = captureDomAnchor(editor, '> Use stable API.\n\n', 0, '> Use stable API.')
    expect(anchor).not.toBeNull()

    // User types below the quote.
    editor.append(document.createTextNode('Follow up'))
    expect(resolveDomAnchor(anchor!, '> Use stable API.\n\nFollow up', editor, '> Use stable API.')).toBe(0)

    // User inserts a paragraph above the quote without touching the quote node.
    editor.insertBefore(document.createElement('br'), editor.firstChild)
    editor.insertBefore(document.createElement('br'), editor.firstChild)
    editor.insertBefore(document.createTextNode('Intro'), editor.firstChild)
    expect(
      resolveDomAnchor(anchor!, 'Intro\n\n> Use stable API.\n\nFollow up', editor, '> Use stable API.')
    ).toBe(7)
  })

  it('invalidates immediately when replaceChildren repaints byte-identical text', () => {
    const editor = mountEditor()
    renderLines(editor, '> Use stable API.\n\nFollow up')
    const anchor = captureDomAnchor(editor, '> Use stable API.\n\nFollow up', 0, '> Use stable API.')
    expect(anchor).not.toBeNull()

    // Full repaint with identical text detaches original nodes.
    renderLines(editor, '> Use stable API.\n\nFollow up')
    expect(resolveDomAnchor(anchor!, '> Use stable API.\n\nFollow up', editor, '> Use stable API.')).toBeNull()
  })

  it('drops when the quote node is edited, split, loses line boundary, or is pre-edit invalidated', () => {
    const editor = mountEditor()
    renderLines(editor, '> Line 1\n> Line 2\n\nFollow')
    const anchor = captureDomAnchor(editor, '> Line 1\n> Line 2\n\nFollow', 0, '> Line 1\n> Line 2')
    expect(anchor).not.toBeNull()

    // Inserting a node inside the multi-line quote breaks contiguous sequence.
    const br = editor.childNodes[1]!
    const extra = document.createTextNode('X')
    editor.insertBefore(extra, br)
    expect(resolveDomAnchor(anchor!, '> Line 1X\n> Line 2\n\nFollow', editor, '> Line 1\n> Line 2')).toBeNull()
    extra.remove()

    // Removing both separating <br>s merges Follow onto line 2 (loses line boundary).
    const sep1 = editor.childNodes[3]!
    const sep2 = editor.childNodes[4]!
    sep1.remove()
    sep2.remove()
    expect(resolveDomAnchor(anchor!, '> Line 1\n> Line 2Follow', editor, '> Line 1\n> Line 2')).toBeNull()

    // Restore separators -> intact again; setting invalidated=true fails closed even on intact nodes.
    editor.insertBefore(sep1, editor.lastChild)
    editor.insertBefore(sep2, editor.lastChild)
    expect(resolveDomAnchor(anchor!, '> Line 1\n> Line 2\n\nFollow', editor, '> Line 1\n> Line 2')).toBe(0)
    anchor!.invalidated = true
    expect(resolveDomAnchor(anchor!, '> Line 1\n> Line 2\n\nFollow', editor, '> Line 1\n> Line 2')).toBeNull()
  })
})

describe('selectionOffsetsInEditor', () => {
  it('maps Ctrl+A, single-line ranges, and chip-spanning ranges accurately', () => {
    const editor = mountEditor()
    const chip = document.createElement('span')
    chip.contentEditable = 'false'
    chip.dataset.refText = '@file:`a.md`'
    chip.textContent = 'a.md'
    const t1 = document.createTextNode('> Quote')
    const t2 = document.createTextNode('See ')
    const t3 = document.createTextNode(' now')
    editor.append(t1, document.createElement('br'), document.createElement('br'), t2, chip, t3)

    const sel = window.getSelection()!
    const all = document.createRange()
    all.selectNodeContents(editor)
    sel.removeAllRanges()
    sel.addRange(all)
    expect(selectionOffsetsInEditor(editor, sel)).toEqual([{ start: 0, end: '> Quote\n\nSee @file:`a.md` now'.length }])

    const tail = document.createRange()
    tail.setStart(t2, 0)
    tail.setEnd(t3, 4)
    sel.removeAllRanges()
    sel.addRange(tail)
    expect(selectionOffsetsInEditor(editor, sel)).toEqual([{ start: 9, end: 29 }])

    // Range endpoint inside chip descendant fails closed (returns null -> opaque).
    const bad = document.createRange()
    bad.setStart(chip.firstChild!, 1)
    bad.setEnd(t3, 2)
    sel.removeAllRanges()
    sel.addRange(bad)
    expect(selectionOffsetsInEditor(editor, sel)).toBeNull()
  })
})

describe('findComposerEditor', () => {
  it('finds the unique composer editor inside form/surface and ignores message edit boxes', () => {
    document.body.innerHTML = `
      <div data-composer-target="main">
        <div data-role="user"><div contenteditable="true" id="msg-edit"></div></div>
        <form>
          <span id="marker"></span>
          <div contenteditable="true" role="textbox" id="composer-input"></div>
        </form>
      </div>
    `
    expect(findComposerEditor(document.getElementById('marker'))).toBe(document.getElementById('composer-input'))
  })
})
