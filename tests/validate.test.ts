import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const BUNDLE_PATH = path.resolve(__dirname, '../desktop/plugin.js')

describe('desktop/plugin.js admission & SDK compliance', () => {
  it('exists and is a non-empty ESM bundle', () => {
    expect(fs.existsSync(BUNDLE_PATH)).toBe(true)
    const src = fs.readFileSync(BUNDLE_PATH, 'utf8')
    expect(src.length).toBeGreaterThan(500)
    expect(src).toMatch(/export\s*\{[\s\S]*default/)
  })

  it('imports only allowed Hermes Desktop SDK modules (@hermes/plugin-sdk, react, react/jsx-runtime)', () => {
    const src = fs.readFileSync(BUNDLE_PATH, 'utf8')
    const allowed = new Set(['@hermes/plugin-sdk', 'react', 'react/jsx-runtime'])
    const imports = Array.from(src.matchAll(/\bfrom\s*["']([^"']+)["']/g)).map((m) => m[1])
    expect(imports.length).toBeGreaterThan(0)
    for (const mod of imports) {
      expect(allowed.has(mod!)).toBe(true)
    }
    expect(src).not.toMatch(/react-dom/)
  })

  it('contains zero forbidden or review-warning patterns from plugin_validate_desktop.py', () => {
    const src = fs.readFileSync(BUNDLE_PATH, 'utf8')
    expect(src).not.toMatch(/(?<![\w$.])eval\(|\bnew\s+Function\(/)
    expect(src).not.toMatch(/createElement\(\s*['"]script['"]\s*\)|<script\b/)
    expect(src).not.toMatch(/\b(?:window|globalThis|self)\s*(?:\?\.|\.)\s*hermesDesktop\b/)
    expect(src).not.toMatch(/\[data-(?:slot|tour|sidebar|testid|tree-[\w-]+|pane-host|titlebar-cluster)\b/)
    expect(src).not.toMatch(/\.observe\(\s*document\.body\b/)
    expect(src).not.toMatch(/\b(?:querySelector(?:All)?|closest|getElementsByTagName|createElement)\(\s*[`'"]webview\b/)
  })

  it('uses zero hardcoded hex or rgb(a) color literals', () => {
    const src = fs.readFileSync(BUNDLE_PATH, 'utf8')
    expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(src).not.toMatch(/\brgba?\s*\(/)
    expect(src).not.toMatch(/\bhsla?\s*\(/)
  })
})
