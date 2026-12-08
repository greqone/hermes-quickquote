// Cut at the core i18n React-context boundary (config IPC). Tooltip only reads t.keybinds.actions.
import type { ReactNode } from 'react'

export function useI18n() {
  return { t: { keybinds: { actions: {} } }, locale: 'en', setLocale: () => {} } as any
}
export const I18nProvider = ({ children }: { children: ReactNode }) => children
export const getConfigDisplayLanguage = () => null
export const withConfigDisplayLanguage = (x: unknown) => x
export type I18nConfigClient = unknown
export type I18nContextValue = unknown
