/**
 * Visual-harness SDK shim: re-exports the REAL Hermes Desktop UI components from
 * apps/desktop/src and stubs only backend-bound boundaries (composer IPC,
 * gateway state, clipboard, haptics, plugin i18n registry).
 */
import { atom } from 'nanostores'
import { useStore } from '@nanostores/react'
import { createContext, useContext } from 'react'

export { Button } from '@/components/ui/button'
export { Kbd, KbdGroup } from '@/components/ui/kbd'
export { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
export { SegmentedControl } from '@/components/ui/segmented-control'
export { Tip, TooltipProvider } from '@/components/ui/tooltip'
export { ListRow, ToggleRow } from '@/app/settings/primitives'
export { cn } from '@/lib/utils'
export * as icons from '@/lib/icons'
export { formatModifierToken } from '@/lib/keybinds/combo'
export { useStore as useValue } from '@nanostores/react'
export { atom, computed } from 'nanostores'

export const COMPOSER_AREAS = {
  top: 'composer.top',
  bottom: 'composer.bottom',
  middleware: 'composer.middleware'
} as const
export const KEYBINDS_AREA = 'keybinds'
export const PALETTE_AREA = 'palette'

export const haptic = () => {}
export const clipboardLog: string[] = []
export const writeClipboardText = async (text: string) => {
  clipboardLog.push(text)
  return true
}

// ---- composer session context (same shape as core ComposerSessionInfo) ----
export interface ComposerSessionInfo {
  sessionId: string | null
  storedSessionId: string | null
}
const ComposerSessionContext = createContext<ComposerSessionInfo>({ sessionId: null, storedSessionId: null })
export const ComposerSessionProvider = ComposerSessionContext.Provider
export const useComposerSession = (): ComposerSessionInfo => useContext(ComposerSessionContext)

// ---- host.composer bound to real <textarea> elements keyed by target ----
const textareas = new Map<string, HTMLTextAreaElement>()
export function bindComposer(key: string, el: HTMLTextAreaElement | null) {
  if (el) textareas.set(key, el)
}
function resolve(addr: string | null): HTMLTextAreaElement | null {
  return textareas.get(addr ?? 's-main') ?? null
}
export const host = {
  composer: {
    async getDraft(addr: string | null) {
      return resolve(addr)?.value ?? null
    },
    async setDraft(addr: string | null, text: string) {
      const el = resolve(addr)
      if (!el) return false
      el.value = text
      el.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    },
    async insertText(addr: string | null, text: string, opts?: { mode?: string }) {
      const el = resolve(addr)
      if (!el) return false
      const base = el.value
      const sep = opts?.mode === 'block' && base && !base.endsWith('\n') ? '\n\n' : ''
      el.value = `${base}${sep}${text}`
      el.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    },
    focus(addr: string | null) {
      resolve(addr)?.focus()
    }
  },
  state: {
    activeSessionId: atom<string | null>('s-main'),
    focusedSessionId: atom<string | null>('s-main'),
    focusedStoredSessionId: atom<string | null>('s-main')
  }
}

// ---- plugin i18n ----
export const $locale = atom<string>('en')
const bundles = new Map<string, Record<string, Record<string, unknown>>>()
export function registerPluginBundles(id: string, b: Record<string, Record<string, unknown>>) {
  bundles.set(id, b)
}
export function translatePlugin(id: string, key: string, ...args: unknown[]): string {
  const b = bundles.get(id) ?? {}
  const entry = (b[$locale.get()] ?? {})[key] ?? (b.en ?? {})[key]
  if (typeof entry === 'function') return (entry as (...a: unknown[]) => string)(...args)
  return typeof entry === 'string' ? entry : key
}
export function usePluginI18n(id: string) {
  useStore($locale)
  return (key: string, ...args: unknown[]) => translatePlugin(id, key, ...args)
}
