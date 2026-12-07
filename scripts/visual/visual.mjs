// Headless Chromium visual verification of the SHIPPED desktop/plugin.js mounted
// inside real Hermes Desktop components + real compiled dist CSS.
// Launches its OWN headless browser — never attaches to an operator CDP endpoint.
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..', '..')
const DESK =
  process.env.HERMES_DESKTOP_DIR ||
  path.join(process.env.LOCALAPPDATA || '', 'hermes', 'hermes-agent', 'apps', 'desktop')
// Playwright comes from the Hermes Desktop toolchain (no extra devDependency in this repo).
function resolvePlaywright() {
  const roots = [DESK, path.resolve(DESK, '..', '..')]
  for (const root of roots) {
    for (const id of ['playwright', '@playwright/test']) {
      try {
        return createRequire(path.join(root, 'package.json')).resolve(id)
      } catch {
        // try the next candidate
      }
    }
  }
  throw new Error(`playwright not resolvable from ${roots.join(' or ')} — set HERMES_DESKTOP_DIR`)
}
const pw = await import(pathToFileURL(resolvePlaywright()).href)
const chromium = pw.chromium ?? pw.default?.chromium
const OUT = path.join(REPO, '.visual-out', 'shots')
fs.mkdirSync(OUT, { recursive: true })
const stamp = Date.now()

// Portal (default skin) seeds — copied from apps/desktop/src/themes/portal.ts, applied the
// same way core applyTheme() does (root inline --theme-* seeds + --dt-* palette tokens).
const PORTAL = {
  dark: {
    '--theme-foreground': '#f2f2f2', '--theme-primary': '#8585ff', '--theme-secondary': '#202024',
    '--theme-accent-soft': '#242429', '--theme-midground': '#8585ff', '--theme-warm': '#8585ff',
    '--theme-background-seed': '#07071a', '--theme-sidebar-seed': '#0a0a1a', '--theme-card-seed': '#131325',
    '--theme-elevated-seed': '#0d0d1e', '--theme-bubble-seed': '#131325',
    '--dt-border': '#29292f', '--dt-input': '#383840', '--dt-ring': '#8585ff', '--dt-muted': '#1c1c20',
    '--dt-composer-ring': '#8585ff', '--dt-primary-foreground': '#0e0e10', '--dt-accent-foreground': '#f2f2f2',
    '--dt-secondary-foreground': '#f2f2f2'
  },
  light: {
    '--theme-foreground': '#171719', '--theme-primary': '#0000f2', '--theme-secondary': '#e5e5e5',
    '--theme-accent-soft': '#e8e8e8', '--theme-midground': '#0000f2', '--theme-warm': '#0000f2',
    '--theme-background-seed': '#f2f2f2', '--theme-sidebar-seed': '#eeeeee', '--theme-card-seed': '#fafafa',
    '--theme-elevated-seed': '#fafafa', '--theme-bubble-seed': '#e5e5e5',
    '--dt-border': '#d8d8d8', '--dt-input': '#c5c5c5', '--dt-ring': '#0000f2', '--dt-muted': '#e8e8e8',
    '--dt-composer-ring': '#0000f2', '--dt-primary-foreground': '#f2f2f2', '--dt-accent-foreground': '#171719',
    '--dt-secondary-foreground': '#303037'
  }
}

const results = []
const errors = []
const browser = await chromium.launch({ headless: true, args: ['--allow-file-access-from-files', '--force-device-scale-factor=2'] })

for (const mode of ['dark', 'light']) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 760 }, deviceScaleFactor: 2 })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => errors.push(`[${mode}] pageerror: ${e.message}`))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`[${mode}] console: ${m.text().slice(0, 300)}`)
  })
  await page.goto(pathToFileURL(path.join(REPO, '.visual-out', 'index.html')).href)
  await page.evaluate(
    ({ mode, vars }) => {
      const r = document.documentElement
      r.classList.toggle('dark', mode === 'dark')
      r.dataset.hermesMode = mode
      r.style.setProperty('color-scheme', mode)
      for (const [k, v] of Object.entries(vars)) r.style.setProperty(k, v)
    },
    { mode, vars: PORTAL[mode] }
  )
  await page.waitForSelector('#p2', { timeout: 15000 })

  // 1) Select a phrase in the assistant reply with a REAL mouse drag.
  const p2 = await page.$('#p2')
  const box = await p2.boundingBox()
  const textHandle = await page.evaluateHandle(() => document.querySelector('#p2').firstChild)
  const rects = await page.evaluate((node) => {
    const r = document.createRange()
    const t = node.textContent
    const s = t.indexOf('exact failure mode')
    r.setStart(node, s)
    r.setEnd(node, s + 'exact failure mode'.length)
    const b = r.getBoundingClientRect()
    return { x0: b.left + 1, x1: b.right - 1, y: b.top + b.height / 2 }
  }, textHandle)
  await page.mouse.move(rects.x0, rects.y)
  await page.mouse.down()
  await page.mouse.move((rects.x0 + rects.x1) / 2, rects.y, { steps: 4 })
  const midDrag = await page.$('[data-quickquote-ui="popover"]')
  await page.mouse.move(rects.x1, rects.y, { steps: 4 })
  await page.mouse.up()
  const pop = await page.waitForSelector('[data-quickquote-ui="popover"]', { timeout: 3000 })
  await page.waitForTimeout(250)

  const popInfo = await page.evaluate(() => {
    const el = document.querySelector('[data-quickquote-ui="popover"]')
    const cs = getComputedStyle(el)
    const b = el.getBoundingClientRect()
    const sel = window.getSelection().getRangeAt(0).getBoundingClientRect()
    const quoteBtn = el.querySelector('[data-quickquote-action="quote"]')
    const qcs = getComputedStyle(quoteBtn)
    return {
      selection: window.getSelection().toString(),
      visible: el.checkVisibility(),
      bg: cs.backgroundColor,
      border: cs.borderTopColor,
      radius: cs.borderTopLeftRadius,
      shadow: cs.boxShadow !== 'none',
      quoteColor: qcs.color,
      quoteHeight: quoteBtn.getBoundingClientRect().height,
      popoverBottom: b.bottom,
      popoverCenterX: b.left + b.width / 2,
      selTop: sel.top,
      selCenterX: sel.left + sel.width / 2,
      text: el.innerText.replace(/\s+/g, ' ').trim(),
      hasTitleAttr: !!el.querySelector('[title]'),
      portaledToBody: el.closest('[data-chat-surface]') === null
    }
  })
  await page.screenshot({ path: path.join(OUT, `${stamp}-${mode}-1-popover.png`), clip: { x: 0, y: Math.max(0, box.y - 140), width: 900, height: 260 } })

  // 2) Click Quote (real click) → composer receives the quote; strip appears.
  await page.click('[data-quickquote-action="quote"]')
  await page.waitForSelector('[data-quickquote-ui="composer-strip"]', { timeout: 3000 })
  // Second quote, from the code block, to exercise the code chip + count.
  const codeRect = await page.evaluate(() => {
    const node = document.querySelector('#code').firstChild
    const r = document.createRange()
    r.setStart(node, 0)
    r.setEnd(node, 'const delay = base * 2 ** attempt'.length)
    const b = r.getBoundingClientRect()
    return { x0: b.left + 1, x1: b.right - 1, y: b.top + b.height / 2 }
  })
  await page.mouse.move(codeRect.x0, codeRect.y)
  await page.mouse.down()
  await page.mouse.move(codeRect.x1, codeRect.y, { steps: 6 })
  await page.mouse.up()
  await page.waitForSelector('[data-quickquote-ui="popover"]', { timeout: 3000 })
  await page.click('[data-quickquote-action="quote"]')
  await page.waitForFunction(() => document.querySelectorAll('[data-quickquote-ui="strip-row"]').length === 2, null, { timeout: 3000 })
  await page.mouse.move(5, 5)
  await page.waitForTimeout(250)

  const stripInfo = await page.evaluate(() => {
    const strip = document.querySelector('[data-quickquote-ui="composer-strip"]')
    const cs = getComputedStyle(strip)
    const ta = document.querySelector('[data-harness="composer"]')
    return {
      draft: ta.value,
      rows: document.querySelectorAll('[data-quickquote-ui="strip-row"]').length,
      text: strip.innerText.replace(/\s+/g, ' ').trim(),
      bg: cs.backgroundColor,
      border: cs.borderTopColor,
      visible: strip.checkVisibility(),
      accentBar: getComputedStyle(strip.querySelector('[data-quickquote-ui="strip-row"] > span')).backgroundColor,
      hasTitleAttr: !!strip.querySelector('[title]'),
      removeButtons: strip.querySelectorAll('[data-quickquote-action="remove-quote"]').length,
      removeType: strip.querySelector('[data-quickquote-action="remove-quote"]').getAttribute('type')
    }
  })
  const shell = await (await page.$('[data-harness="composer-shell"]')).boundingBox()
  const stripBox = await (await page.$('[data-quickquote-ui="composer-strip"]')).boundingBox()
  await page.screenshot({
    path: path.join(OUT, `${stamp}-${mode}-2-strip.png`),
    clip: { x: stripBox.x - 16, y: stripBox.y - 16, width: stripBox.width + 32, height: shell.y + shell.height - stripBox.y + 32 }
  })

  // 3) Settings page (real ListRow / ToggleRow / SegmentedControl).
  const settingsBox = await (await page.$('#settings-panel')).boundingBox()
  await page.screenshot({ path: path.join(OUT, `${stamp}-${mode}-3-settings.png`), clip: settingsBox })
  const settingsInfo = await page.evaluate(() => {
    const s = document.querySelector('[data-quickquote-ui="settings"]')
    return {
      switches: s.querySelectorAll('[role="switch"]').length,
      segmented: s.querySelectorAll('button').length,
      preview: s.querySelector('[data-quickquote-preview="prose"]').innerText,
      hasTitleAttr: !!s.querySelector('[title]')
    }
  })

  // 4) Remove one quote through the strip (real click) and verify draft surgery.
  await page.click('[data-quickquote-action="remove-quote"]')
  await page.waitForFunction(() => document.querySelectorAll('[data-quickquote-ui="strip-row"]').length === 1, null, { timeout: 3000 })
  const afterRemove = await page.evaluate(() => document.querySelector('[data-harness="composer"]').value)

  results.push({ mode, midDragPopover: !!midDrag, popInfo, stripInfo, settingsInfo, afterRemove })
  await ctx.close()
}

await browser.close()
fs.writeFileSync(path.join(OUT, `${stamp}-report.json`), JSON.stringify({ results, errors }, null, 2))

// ---- hard assertions: the harness fails on any regression, not just prints ----
const failures = [...errors]
const expectedAfterRemove = '> ```ts\n> const delay = base * 2 ** attempt\n> ```\n\n'
for (const r of results) {
  const p = r.popInfo
  const s = r.stripInfo
  const check = (ok, msg) => ok || failures.push(`[${r.mode}] ${msg}`)
  check(!r.midDragPopover, 'popover must not open while the mouse button is still held')
  check(p.visible, 'popover not visible')
  check(p.selection === 'exact failure mode', `unexpected selection ${JSON.stringify(p.selection)}`)
  check(Math.abs(p.popoverCenterX - p.selCenterX) < 2, 'popover not centred over the selection')
  check(p.popoverBottom <= p.selTop, 'popover overlaps the selection')
  check(p.portaledToBody, 'popover must portal out of the chat surface')
  check(p.quoteHeight >= 24, 'quote button hit target too small')
  check(!p.hasTitleAttr && !s.hasTitleAttr && !r.settingsInfo.hasTitleAttr, 'native title= tooltip found')
  check(s.visible && s.rows === 2 && s.removeButtons === 2, 'strip did not track both quotes')
  check(s.removeType === 'button', 'remove control must be type=button')
  check(
    s.draft === '> exact failure mode\n\n> ```ts\n> const delay = base * 2 ** attempt\n> ```\n\n',
    `unexpected composer draft ${JSON.stringify(s.draft)}`
  )
  check(r.settingsInfo.switches === 2, 'settings toggles missing')
  check(r.afterRemove === expectedAfterRemove, `remove left ${JSON.stringify(r.afterRemove)}`)
}
console.log(JSON.stringify({ stamp, shots: OUT, failures }, null, 2))
if (failures.length) process.exit(1)
