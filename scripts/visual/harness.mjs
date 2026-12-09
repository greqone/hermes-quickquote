// Shared plumbing for the shipped-bundle harness scripts (visual.mjs, gallery.mjs).
// Launches its OWN headless Chromium — never attaches to an operator CDP endpoint.
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

export const DESK =
  process.env.HERMES_DESKTOP_DIR ||
  path.join(process.env.LOCALAPPDATA || '', 'hermes', 'hermes-agent', 'apps', 'desktop')
export const BUNDLE_DIR = process.env.QQ_VISUAL_OUT || path.join(os.tmpdir(), 'hermes-quickquote-visual')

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

export async function launchBrowser() {
  const pw = await import(pathToFileURL(resolvePlaywright()).href)
  const chromium = pw.chromium ?? pw.default?.chromium
  return chromium.launch({ headless: true, args: ['--allow-file-access-from-files', '--force-device-scale-factor=2'] })
}

// Portal (default skin) seeds — copied from apps/desktop/src/themes/portal.ts, applied the
// same way core applyTheme() does (root inline --theme-* seeds + --dt-* palette tokens).
export const PORTAL = {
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

/** A 2x page on the harness bundle with the Portal skin applied; page errors are pushed to `errors`. */
export async function openHarness(browser, mode, errors, viewport = { width: 1280, height: 760 }) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2 })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => errors.push(`[${mode}] pageerror: ${e.message}`))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`[${mode}] console: ${m.text().slice(0, 300)}`)
  })
  await page.goto(pathToFileURL(path.join(BUNDLE_DIR, 'index.html')).href)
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
  return { ctx, page }
}

/** Select `phrase` inside `selector` with a real mouse drag and wait for the Quote popover. */
export async function dragSelect(page, selector, phrase) {
  const r = await page.evaluate(
    ({ selector, phrase }) => {
      const root = document.querySelector(selector)
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const i = n.data.indexOf(phrase)
        if (i < 0) continue
        const range = document.createRange()
        range.setStart(n, i)
        range.setEnd(n, i + phrase.length)
        const rects = range.getClientRects()
        const first = rects[0]
        const last = rects[rects.length - 1]
        return {
          x0: first.left + 1,
          y0: first.top + first.height / 2,
          x1: last.right - 1,
          y1: last.top + last.height / 2
        }
      }
      return null
    },
    { selector, phrase }
  )
  if (!r) throw new Error(`phrase not found in ${selector}: ${phrase}`)
  await page.mouse.move(r.x0, r.y0)
  await page.mouse.down()
  await page.mouse.move(r.x1, r.y1, { steps: 8 })
  await page.mouse.up()
  await page.waitForSelector('[data-quickquote-ui="popover"]', { timeout: 3000 })
  await page.waitForTimeout(300)
}
