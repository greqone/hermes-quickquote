import { KbdGroup, ListRow, SegmentedControl, ToggleRow, useValue } from '@hermes/plugin-sdk'

import { formatQuoteBlock, type QuoteStyle } from '../format'
import { useQuickQuoteI18n } from '../i18n'
import type { QuoteSourceScope } from '../selection'
import { quoteShortcutKeys } from '../shortcut'
import { $settings, updateSettings } from '../state'

const SAMPLE_CODE = 'const next = composeDraftWithQuote(draft, block)'
const PREVIEW_CLASS =
  'min-w-0 overflow-x-auto whitespace-pre-wrap rounded-lg border border-(--ui-stroke-tertiary) bg-(--ui-bg-quaternary) p-2.5 font-mono text-xs leading-relaxed text-(--ui-text-secondary)'

export function QuickQuoteSettingsPage() {
  const settings = useValue($settings)
  const t = useQuickQuoteI18n()

  const styleOptions: ReadonlyArray<{ id: QuoteStyle; label: string }> = [
    { id: 'markdown', label: t('settings.style.markdown') },
    { id: 'labeled', label: t('settings.style.labeled') },
    { id: 'xml', label: t('settings.style.xml') }
  ]

  const sourceOptions: ReadonlyArray<{ id: QuoteSourceScope; label: string }> = [
    { id: 'assistant', label: t('settings.sources.assistant') },
    { id: 'all', label: t('settings.sources.all') }
  ]

  const prosePreview = formatQuoteBlock(t('settings.preview.sampleProse'), {
    style: settings.style,
    wrapCodeBlocks: settings.wrapCodeBlocks
  })

  const codePreview = formatQuoteBlock(SAMPLE_CODE, {
    style: settings.style,
    isCode: true,
    codeLanguage: 'ts',
    wrapCodeBlocks: settings.wrapCodeBlocks
  })

  return (
    <div className="flex flex-col" data-quickquote-ui="settings">
      <p className="pb-1 text-[length:var(--conversation-caption-font-size)] text-(--ui-text-tertiary)">
        {t('settings.subtitle')}
      </p>

      <ListRow
        action={
          <SegmentedControl
            onChange={(style) => updateSettings({ style })}
            options={styleOptions}
            sizing="content"
            value={settings.style}
          />
        }
        description={t('settings.style.description')}
        title={t('settings.style.title')}
      />

      <ListRow
        action={
          <SegmentedControl
            onChange={(sources) => updateSettings({ sources })}
            options={sourceOptions}
            sizing="content"
            value={settings.sources}
          />
        }
        description={t('settings.sources.description')}
        title={t('settings.sources.title')}
      />

      <ToggleRow
        checked={settings.showComposerStrip}
        description={t('settings.strip.description')}
        label={t('settings.strip.label')}
        onChange={(showComposerStrip) => updateSettings({ showComposerStrip })}
      />

      <ToggleRow
        checked={settings.wrapCodeBlocks}
        description={t('settings.code.description')}
        label={t('settings.code.label')}
        onChange={(wrapCodeBlocks) => updateSettings({ wrapCodeBlocks })}
      />

      <ListRow
        action={<KbdGroup keys={quoteShortcutKeys()} />}
        description={t('settings.shortcut.description')}
        title={t('settings.shortcut.title')}
      />

      <ListRow
        below={
          <div className="mt-2.5 grid gap-2 @2xl:grid-cols-2">
            <pre className={PREVIEW_CLASS} data-quickquote-preview="prose">
              {prosePreview}
            </pre>
            <pre className={PREVIEW_CLASS} data-quickquote-preview="code">
              {codePreview}
            </pre>
          </div>
        }
        description={t('settings.preview.description')}
        title={t('settings.preview.title')}
        wide
      />
    </div>
  )
}
