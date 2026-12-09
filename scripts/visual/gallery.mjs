// Marketplace gallery + catalog banner rendered from the SHIPPED desktop/plugin.js, mounted in
// real Hermes Desktop components and compiled CSS (see build.mjs). Writes docs/images/*.png.
// The conversation is a fixture; the Desktop sidebar and title bar are not part of the render.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { DESK, dragSelect, launchBrowser, openHarness } from './harness.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const OUT = path.resolve(HERE, '..', '..', 'docs', 'images')
fs.mkdirSync(OUT, { recursive: true })

const FOLLOW_UP = 'Is the config reload the race you mean here?'
const errors = []
const report = {}
const browser = await launchBrowser()

/** Collect two quotes, type a follow-up question, then open the popover on a fresh selection. */
async function stageConversation(page, mode) {
  await dragSelect(page, '#p2', 'exact failure mode')
  await page.click('[data-quickquote-action="quote"]')
  await page.waitForSelector('[data-quickquote-ui="composer-strip"]', { timeout: 3000 })
  await dragSelect(page, '#code', 'const delay = base * 2 ** attempt')
  await page.click('[data-quickquote-action="quote"]')
  await page.waitForFunction(() => document.querySelectorAll('[data-quickquote-ui="strip-row"]').length === 2)
  await page.click('[data-harness="composer"]')
  await page.keyboard.press('Control+End')
  await page.keyboard.type(FOLLOW_UP, { delay: 5 })
  await page.waitForTimeout(400)
  await dragSelect(page, '#p1', 'When the config reload races the retry')
  await page.mouse.move(5, 5)
  await page.waitForTimeout(300)
  const state = await page.evaluate(() => ({
    draft: document.querySelector('[data-harness="composer"]').value,
    rows: document.querySelectorAll('[data-quickquote-ui="strip-row"]').length,
    removeButtons: document.querySelectorAll('[data-quickquote-action="remove-quote"]').length,
    popover: !!document.querySelector('[data-quickquote-ui="popover"]')?.checkVisibility(),
    selection: window.getSelection().toString()
  }))
  report[mode] = state
  const expectDraft = `> exact failure mode\n\n> \`\`\`ts\n> const delay = base * 2 ** attempt\n> \`\`\`\n\n${FOLLOW_UP}`
  if (state.draft !== expectDraft) errors.push(`[${mode}] unexpected draft ${JSON.stringify(state.draft)}`)
  if (state.rows !== 2 || state.removeButtons !== 2) errors.push(`[${mode}] strip lost a quote after typing`)
  if (!state.popover) errors.push(`[${mode}] popover not open for the hero selection`)
}

const box = async (page, sel) => (await page.$(sel)).boundingBox()

// Gallery look: no settings side panel, a taller composer so the quoted draft is readable.
const HERO_CSS = `#settings-panel{display:none!important}[data-harness="composer"]{min-height:10.5rem}`

for (const mode of ['dark', 'light']) {
  const { ctx, page } = await openHarness(browser, mode, errors, { width: 1280, height: 800 })
  await page.addStyleTag({ content: HERO_CSS })
  await stageConversation(page, mode)
  // 1280x800 CSS at 2x, captured at CSS scale for a 1600x1000 file via a second pass below.
  await page.screenshot({ path: path.join(OUT, `.hero-${mode}-2x.png`) })
  if (mode === 'dark') {
    // "Select" card: the question, the reply and the open popover, cropped to the thread column.
    const thread = await page.evaluate(() => {
      const r = (el) => el.getBoundingClientRect()
      const q = r(document.querySelector('#question'))
      const a = r(document.querySelector('#assistant'))
      const p = r(document.querySelector('[data-quickquote-ui="popover"]'))
      return { left: a.left, right: a.right, top: Math.min(q.top, p.top), bottom: a.bottom }
    })
    await page.screenshot({
      path: path.join(OUT, 'popover.png'),
      clip: { x: thread.left - 24, y: thread.top - 24, width: thread.right - thread.left + 48, height: thread.bottom - thread.top + 36 }
    })
    // "Ask" card: the quote strip and the composer holding both quotes plus the follow-up.
    const strip = await box(page, '[data-quickquote-ui="composer-strip"]')
    const shell = await box(page, '[data-harness="composer-shell"]')
    await page.screenshot({
      path: path.join(OUT, 'composer.png'),
      clip: { x: strip.x - 24, y: strip.y - 24, width: strip.width + 48, height: shell.y + shell.height - strip.y + 48 }
    })
  }
  await ctx.close()
}

// Settings page at a realistic Settings-pane width (container query lays the previews side by side).
{
  const { ctx, page } = await openHarness(browser, 'dark', errors, { width: 1280, height: 1000 })
  await page.addStyleTag({ content: '#settings-panel{width:46rem!important;padding:2rem 2.5rem!important}' })
  await page.waitForTimeout(200)
  const panel = await box(page, '#settings-panel')
  const contentBottom = await page.evaluate(() => {
    const s = document.querySelector('[data-quickquote-ui="settings"]').getBoundingClientRect()
    return s.bottom
  })
  await page.screenshot({
    path: path.join(OUT, 'settings.png'),
    clip: { x: panel.x, y: panel.y, width: panel.width, height: Math.min(panel.height, contentBottom + 32) }
  })
  await ctx.close()
}

// Downscale the 2x hero frames to 1600x1000 inside Chromium (high-quality image smoothing).
async function resizePng(src, dst, width, height) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 })
  const page = await ctx.newPage()
  const data = fs.readFileSync(src).toString('base64')
  await page.setContent(
    `<html><body style="margin:0"><img src="data:image/png;base64,${data}" style="display:block;width:${width}px;height:${height}px"></body></html>`
  )
  await page.waitForFunction(() => document.images[0]?.complete)
  await page.screenshot({ path: dst })
  await ctx.close()
  fs.rmSync(src)
}
await resizePng(path.join(OUT, '.hero-dark-2x.png'), path.join(OUT, 'hero-dark.png'), 1600, 1000)
await resizePng(path.join(OUT, '.hero-light-2x.png'), path.join(OUT, 'hero-light.png'), 1600, 1000)

// Catalog banner (2:1). Typography and layout are ours; the UI inset is the real popover render.
{
  const inset = fs.readFileSync(path.join(OUT, 'popover.png')).toString('base64')
  const strip = fs.readFileSync(path.join(OUT, 'composer.png')).toString('base64')
  const assets = path.join(DESK, 'dist', 'assets')
  const font = (prefix) => {
    const file = fs.readdirSync(assets).find((f) => f.startsWith(prefix) && f.endsWith('.ttf'))
    if (!file) throw new Error(`${prefix}*.ttf not found in ${assets}`)
    return `data:font/ttf;base64,${fs.readFileSync(path.join(assets, file)).toString('base64')}`
  }
  const html = fs.readFileSync(path.join(HERE, 'banner.html'), 'utf8')
    .replace('__FONT_DISPLAY__', font('Oswald-'))
    .replace('__FONT_BODY__', font('MonaSans-'))
    .replace('__POPOVER__', `data:image/png;base64,${inset}`)
    .replace('__COMPOSER__', `data:image/png;base64,${strip}`)
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 600 }, deviceScaleFactor: 1.5 })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => errors.push(`[banner] pageerror: ${e.message}`))
  await page.setContent(html)
  await page.waitForFunction(() => Array.from(document.images).every((i) => i.complete))
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: path.join(OUT, 'banner.png') })
  await ctx.close()
}

await browser.close()
const files = fs.readdirSync(OUT).filter((f) => f.endsWith('.png'))
console.log(JSON.stringify({ out: OUT, files, report, errors }, null, 2))
if (errors.length) process.exit(1)
