import { formatModifierToken } from '@hermes/plugin-sdk'

/** Default combo for the quote keybind (user-rebindable in Settings → Keyboard Shortcuts). */
export const DEFAULT_QUOTE_COMBO = 'alt+q'

/**
 * Keycaps for the default quote shortcut, using the host's own modifier glyphs
 * (`⌥` on macOS, `Alt` elsewhere) and rendered with `KbdGroup` like every
 * other chord in the app.
 */
export function quoteShortcutKeys(): string[] {
  let alt = 'Alt'
  try {
    if (typeof formatModifierToken === 'function') {
      alt = formatModifierToken('alt') || 'Alt'
    }
  } catch {
    // Older hosts: keep the plain fallback.
  }
  return [alt, 'Q']
}
