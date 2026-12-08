import { describe, expect, it } from 'vitest'

import { captureValidSelection, computeAnchorRect } from '../src/selection'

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

function selectTextInNode(
  node: Node,
  startOffset: number,
  endOffset: number,
  rect: DOMRect = makeRect(200, 180, 140, 20)
): Selection {
  const range = document.createRange()
  range.setStart(node, startOffset)
  range.setEnd(node, endOffset)
  range.getClientRects = () => [rect] as unknown as DOMRectList
  range.getBoundingClientRect = () => rect

  const sel = window.getSelection()!
  sel.removeAllRanges()
  sel.addRange(range)
  return sel
}

describe('captureValidSelection', () => {
  it('captures text inside an assistant message and resolves main surface', () => {
    document.body.innerHTML = `
      <div data-chat-surface="" data-composer-target="main">
        <div data-role="assistant">
          <p id="msg">The retry backoff should be exponential.</p>
        </div>
      </div>
    `
    const textNode = document.getElementById('msg')!.firstChild!
    const sel = selectTextInNode(textNode, 4, 17)

    const captured = captureValidSelection(sel, 'assistant', { width: 1280, height: 800 })
    expect(captured).not.toBeNull()
    expect(captured!.text).toBe('retry backoff')
    expect(captured!.role).toBe('assistant')
    expect(captured!.composerTarget).toBe('main')
    expect(captured!.sessionTarget).toBeNull()
    expect(captured!.isCode).toBe(false)
    expect(captured!.anchor.preferredSide).toBe('top')
  })

  it('resolves split tile sessionTarget from data-composer-target="tile:<id>"', () => {
    document.body.innerHTML = `
      <div data-chat-surface="" data-composer-target="tile:sess-42">
        <div data-role="assistant">
          <p id="msg">Tile reply content</p>
        </div>
      </div>
    `
    const textNode = document.getElementById('msg')!.firstChild!
    const sel = selectTextInNode(textNode, 0, 10)

    const captured = captureValidSelection(sel, 'assistant', { width: 1280, height: 800 })
    expect(captured?.sessionTarget).toBe('sess-42')
    expect(captured?.composerTarget).toBe('tile:sess-42')
  })

  it('ignores user messages when scope is assistant-only, and allows them when scope is all', () => {
    document.body.innerHTML = `
      <div data-chat-surface="" data-composer-target="main">
        <div data-role="user">
          <p id="u">My earlier prompt</p>
        </div>
      </div>
    `
    const textNode = document.getElementById('u')!.firstChild!
    const sel = selectTextInNode(textNode, 0, 10)

    expect(captureValidSelection(sel, 'assistant')).toBeNull()
    const allowed = captureValidSelection(sel, 'all')
    expect(allowed?.role).toBe('user')
    expect(allowed?.text).toBe('My earlier')
  })

  it('ignores selections inside editable inputs or Quick Quote UI', () => {
    document.body.innerHTML = `
      <div data-chat-surface="" data-composer-target="main">
        <div data-role="assistant">
          <div contenteditable="true" id="ed">Editable text</div>
          <div data-quickquote-ui="popover"><span id="ui">Quote</span></div>
        </div>
      </div>
    `
    const edSel = selectTextInNode(document.getElementById('ed')!.firstChild!, 0, 8)
    expect(captureValidSelection(edSel, 'all')).toBeNull()

    const uiSel = selectTextInNode(document.getElementById('ui')!.firstChild!, 0, 5)
    expect(captureValidSelection(uiSel, 'all')).toBeNull()
  })

  it('detects fenced code block context and language hint', () => {
    document.body.innerHTML = `
      <div data-chat-surface="" data-composer-target="main">
        <div data-role="assistant">
          <pre><code class="language-typescript" id="code">const answer = 42</code></pre>
        </div>
      </div>
    `
    const codeNode = document.getElementById('code')!.firstChild!
    const sel = selectTextInNode(codeNode, 0, 17)

    const captured = captureValidSelection(sel, 'assistant')
    expect(captured?.isCode).toBe(true)
    expect(captured?.codeLanguage).toBe('typescript')
  })

  it('flips preferredSide to bottom when selection is near the top edge', () => {
    document.body.innerHTML = `
      <div data-chat-surface="" data-composer-target="main">
        <div data-role="assistant"><p id="top">Top line text</p></div>
      </div>
    `
    const sel = selectTextInNode(document.getElementById('top')!.firstChild!, 0, 8, makeRect(200, 24, 100, 18))
    const captured = captureValidSelection(sel, 'assistant', { width: 1280, height: 800 })
    expect(captured?.anchor.preferredSide).toBe('bottom')
  })

  it('returns null when the selection has scrolled completely off screen', () => {
    document.body.innerHTML = `
      <div data-chat-surface="" data-composer-target="main">
        <div data-role="assistant"><p id="off">Off screen</p></div>
      </div>
    `
    const node = document.getElementById('off')!.firstChild!
    const range = document.createRange()
    range.setStart(node, 0)
    range.setEnd(node, 5)
    const offRect = makeRect(200, -80, 90, 20)
    range.getClientRects = () => [offRect] as unknown as DOMRectList
    range.getBoundingClientRect = () => offRect

    expect(computeAnchorRect(range, { width: 1280, height: 800 })).toBeNull()
  })

  it('rejects cross-surface drags spanning two split tiles', () => {
    document.body.innerHTML = `
      <div data-chat-surface="" data-composer-target="tile:a">
        <div data-role="assistant"><p id="a">Left tile</p></div>
      </div>
      <div data-chat-surface="" data-composer-target="tile:b">
        <div data-role="assistant"><p id="b">Right tile</p></div>
      </div>
    `
    const range = document.createRange()
    range.setStart(document.getElementById('a')!.firstChild!, 0)
    range.setEnd(document.getElementById('b')!.firstChild!, 5)
    const rect = makeRect(100, 200, 400, 20)
    range.getClientRects = () => [rect] as unknown as DOMRectList
    range.getBoundingClientRect = () => rect

    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)

    expect(captureValidSelection(sel, 'assistant')).toBeNull()
  })
})
