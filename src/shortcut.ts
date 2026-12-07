import { formatModifierToken } from '@hermes/plugin-sdk'

/** Default combo for the quote keybind (user-rebindable in Settings → Keyboard Shortcuts). */
export const DEFAULT_QUOTE_COMBO = 'alt+q'

/**
 * Human label for the default quote shortcut, using the host's own modifier
 * glyphs (`⌥` on macOS, `Alt` elsewhere) so it matches every other Kbd in the app.
 */
export function formatQuoteShortcut(): string {
  let alt = 'Alt'
  try {
    if (typeof formatModifierToken === 'function') {
      alt = formatModifierToken('alt') || 'Alt'
    }
  } catch {
    // Older hosts: keep the plain fallback.
  }
  return alt.length === 1 ? `${alt}Q` : `${alt}+Q`
}
