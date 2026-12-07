import { type PluginLocaleBundles, type PluginTranslate, usePluginI18n } from '@hermes/plugin-sdk'

export const PLUGIN_ID = 'hermes-quickquote'

const plPlural =
  typeof Intl !== 'undefined' && typeof Intl.PluralRules === 'function'
    ? new Intl.PluralRules('pl')
    : null

function formatPolishCount(n: number, one: string, few: string, many: string): string {
  const category = plPlural
    ? plPlural.select(n)
    : n === 1
      ? 'one'
      : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14)
        ? 'few'
        : 'many'

  if (category === 'one') return `${n} ${one}`
  if (category === 'few') return `${n} ${few}`
  return `${n} ${many}`
}

const EN_MESSAGES = {
  'action.quote': 'Quote',
  'action.quoteSelection': 'Quote selected text',
  'action.quoteTooltip': 'Insert quoted excerpt into composer',
  'action.copyQuote': 'Copy as quote',
  'action.copied': 'Copied',
  'action.removeQuote': 'Remove quote from input',
  'action.removeQuoteNamed': (preview: string) => `Remove quote: ${preview}`,
  'action.clearAll': 'Clear all',
  'popover.ariaLabel': 'Quick Quote actions',
  'strip.quoting': 'Quoted excerpts',
  'strip.count': (n: number) => (n === 1 ? '1 quote' : `${n} quotes`),
  'strip.lines': (n: number) => (n === 1 ? '1 line' : `${n} lines`),
  'strip.code': 'code',
  'palette.quoteSelection': 'Quick Quote: Quote selected text',
  'palette.copySelection': 'Quick Quote: Copy selected text as quote',
  'palette.clearQuotes': 'Quick Quote: Clear quoted excerpts in composer',
  'keybind.quoteSelection': 'Quote selected text into composer',
  'settings.title': 'Quick Quote',
  'settings.subtitle': 'Select any text in a reply to quote it straight into your composer.',
  'settings.style.title': 'Quote format',
  'settings.style.description': 'How quoted excerpts are formatted when inserted into the composer.',
  'settings.style.markdown': 'Markdown (>)',
  'settings.style.labeled': 'Labeled',
  'settings.style.xml': 'Tagged (<quote>)',
  'settings.sources.title': 'Selectable messages',
  'settings.sources.description':
    'Choose whether the Quote popover appears on assistant replies only or on any message in the thread.',
  'settings.sources.assistant': 'Assistant only',
  'settings.sources.all': 'All messages',
  'settings.strip.label': 'Show quote strip above composer',
  'settings.strip.description':
    'Display a compact, removable summary bar above the input for quoted excerpts in the current session.',
  'settings.code.label': 'Preserve code block fences',
  'settings.code.description':
    'When quoting inside a code block, wrap the excerpt in a fenced code block with its language when available.',
  'settings.preview.title': 'Live preview',
  'settings.preview.description': 'Exact text inserted into the composer with your current settings.',
  'settings.preview.sampleProse': 'Verify the exact failure mode before patching the retry policy.',
  'settings.shortcut.title': 'Default shortcut',
  'settings.shortcut.description':
    'Select text in a reply and press your quote shortcut to insert it immediately. Customize it in Settings → Keyboard Shortcuts.'
} as const

const PL_MESSAGES = {
  'action.quote': 'Cytuj',
  'action.quoteSelection': 'Cytuj zaznaczony tekst',
  'action.quoteTooltip': 'Wstaw zaznaczony cytat do pola tekstowego',
  'action.copyQuote': 'Kopiuj jako cytat',
  'action.copied': 'Skopiowano',
  'action.removeQuote': 'Usuń cytat z pola tekstowego',
  'action.removeQuoteNamed': (preview: string) => `Usuń cytat: ${preview}`,
  'action.clearAll': 'Wyczyść wszystko',
  'popover.ariaLabel': 'Akcje Quick Quote',
  'strip.quoting': 'Cytowane fragmenty',
  'strip.count': (n: number) => formatPolishCount(n, 'cytat', 'cytaty', 'cytatów'),
  'strip.lines': (n: number) => formatPolishCount(n, 'linia', 'linie', 'linii'),
  'strip.code': 'kod',
  'palette.quoteSelection': 'Quick Quote: Cytuj zaznaczony tekst',
  'palette.copySelection': 'Quick Quote: Kopiuj zaznaczony tekst jako cytat',
  'palette.clearQuotes': 'Quick Quote: Wyczyść cytaty w polu tekstowym',
  'keybind.quoteSelection': 'Cytuj zaznaczony tekst do pola tekstowego',
  'settings.title': 'Quick Quote',
  'settings.subtitle':
    'Zaznacz dowolny fragment odpowiedzi, aby jednym kliknięciem wstawić go jako cytat do pola tekstowego.',
  'settings.style.title': 'Format cytatu',
  'settings.style.description': 'Sposób formatowania cytowanego fragmentu wstawianego do pola tekstowego.',
  'settings.style.markdown': 'Markdown (>)',
  'settings.style.labeled': 'Z etykietą',
  'settings.style.xml': 'Znacznik (<quote>)',
  'settings.sources.title': 'Źródła cytowania',
  'settings.sources.description':
    'Wybierz, czy dymek Cytuj ma pojawiać się tylko przy odpowiedziach modelu, czy także przy Twoich wiadomościach.',
  'settings.sources.assistant': 'Tylko model',
  'settings.sources.all': 'Wszystkie',
  'settings.strip.label': 'Pokaż pasek cytatów nad polem tekstowym',
  'settings.strip.description':
    'Wyświetla kompaktowy pasek podglądu nad polem wpisywania z możliwością usunięcia pojedynczych cytatów.',
  'settings.code.label': 'Zachowuj bloki kodu',
  'settings.code.description':
    'Podczas cytowania z bloku kodu automatycznie otacza fragment znacznikami ``` i nazwą języka, jeśli jest znana.',
  'settings.preview.title': 'Podgląd na żywo',
  'settings.preview.description': 'Dokładny tekst, który trafi do pola tekstowego przy obecnych ustawieniach.',
  'settings.preview.sampleProse': 'Zweryfikuj dokładny tryb awarii przed zmianą polityki ponowień.',
  'settings.shortcut.title': 'Domyślny skrót',
  'settings.shortcut.description':
    'Zaznacz tekst w odpowiedzi i naciśnij skrót cytowania, aby wstawić go od razu. Możesz go zmienić w Ustawienia → Skróty klawiszowe.'
} as const

export const LOCALE_BUNDLES: PluginLocaleBundles = {
  en: EN_MESSAGES,
  pl: PL_MESSAGES
}

export type QuickQuoteMessageKey = keyof typeof EN_MESSAGES

export function fallbackTranslate(key: string, ...args: unknown[]): string {
  const entry = (EN_MESSAGES as Record<string, string | ((...a: unknown[]) => string)>)[key]
  if (typeof entry === 'function') {
    return entry(...args)
  }
  return typeof entry === 'string' ? entry : key
}

/** Reactive i18n hook with safe English fallback on hosts without `usePluginI18n`. */
export function useQuickQuoteI18n(): PluginTranslate {
  if (typeof usePluginI18n === 'function') {
    const t = usePluginI18n(PLUGIN_ID)
    return (key: string, ...args: unknown[]) => {
      const resolved = t(key, ...args)
      return resolved === key ? fallbackTranslate(key, ...args) : resolved
    }
  }
  return fallbackTranslate
}
