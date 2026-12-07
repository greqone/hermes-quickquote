import { useStore } from '@nanostores/react'
import { atom as nanoAtom, computed as nanoComputed } from 'nanostores'
import React, { createContext, useContext } from 'react'
import { vi } from 'vitest'

export const COMPOSER_AREAS = {
  top: 'composer.top',
  bottom: 'composer.bottom',
  underside: 'composer.underside',
  leading: 'composer.leading',
  actions: 'composer.actions',
  middleware: 'composer.middleware',
  attachments: 'composer.attachments',
  microActions: 'composer.microActions',
  atCompletions: 'composer.atCompletions',
  modelPill: 'composer.modelPill',
  contextMenu: 'composer.contextMenu'
} as const

export const KEYBINDS_AREA = 'keybinds' as const
export const PALETTE_AREA = 'palette' as const
export const STATUSBAR_AREAS = {
  left: 'statusBar.left',
  right: 'statusBar.right'
} as const

export const atom = nanoAtom
export const computed = nanoComputed
export const useValue = useStore

export function cn(...inputs: Array<string | false | null | undefined>): string {
  return inputs.filter(Boolean).join(' ')
}

export interface ComposerSessionInfo {
  readonly sessionId: string | null
  readonly storedSessionId: string | null
}

const ComposerSessionContext = createContext<ComposerSessionInfo>({
  sessionId: 'sess-main',
  storedSessionId: 'sess-main'
})

export const MockComposerSessionProvider: React.FC<{
  value: ComposerSessionInfo
  children?: React.ReactNode
}> = ({ value, children }) => (
  <ComposerSessionContext.Provider value={value}>{children}</ComposerSessionContext.Provider>
)

export function useComposerSession(): ComposerSessionInfo {
  return useContext(ComposerSessionContext)
}

const activeSessionId = nanoAtom<string | null>('sess-main')
const focusedSessionId = nanoAtom<string | null>('sess-main')
const focusedStoredSessionId = nanoAtom<string | null>('sess-main')
const drafts = new Map<string, string>()

function keyFor(sessionId: string | null | undefined): string {
  if (!sessionId) {
    return focusedStoredSessionId.get() ?? activeSessionId.get() ?? '__main__'
  }
  return sessionId
}

export const __mockComposer = {
  drafts,
  getDraft: vi.fn(async (sessionId?: string | null): Promise<string | null> => {
    const key = keyFor(sessionId)
    return drafts.get(key) ?? ''
  }),
  setDraft: vi.fn(async (sessionId: string | null, text: string): Promise<boolean> => {
    const key = keyFor(sessionId)
    drafts.set(key, text)
    return true
  }),
  insertText: vi.fn(
    async (sessionId: string | null, text: string, opts?: { mode?: string }): Promise<boolean> => {
      const value = text.trim()
      if (!value) return false
      const key = keyFor(sessionId)
      const prev = drafts.get(key) ?? ''
      const sep = opts?.mode === 'inline' ? (prev ? ' ' : '') : prev && !prev.endsWith('\n') ? '\n\n' : ''
      drafts.set(key, `${prev}${sep}${value}`)
      return true
    }
  ),
  submit: vi.fn((_sessionId: string | null, _text: string) => true),
  focus: vi.fn((_sessionId?: string | null) => {}),
  reset() {
    drafts.clear()
    activeSessionId.set('sess-main')
    focusedSessionId.set('sess-main')
    focusedStoredSessionId.set('sess-main')
    this.getDraft.mockClear()
    this.setDraft.mockClear()
    this.insertText.mockClear()
    this.submit.mockClear()
    this.focus.mockClear()
  }
}

export const host = {
  composer: {
    getDraft: (sessionId?: string | null) => __mockComposer.getDraft(sessionId),
    setDraft: (sessionId: string | null, text: string) => __mockComposer.setDraft(sessionId, text),
    insertText: (sessionId: string | null, text: string, opts?: { mode?: string }) =>
      __mockComposer.insertText(sessionId, text, opts),
    submit: (sessionId: string | null, text: string) => __mockComposer.submit(sessionId, text),
    focus: (sessionId?: string | null) => __mockComposer.focus(sessionId)
  },
  state: {
    activeSessionId,
    focusedSessionId,
    focusedStoredSessionId
  }
}

export const writeClipboardText = vi.fn(async (_text: string) => true)
export const haptic = vi.fn((_kind?: string) => {})
export const formatModifierToken = (token: string) => (token === 'alt' ? 'Alt' : token)

const mockLocaleBundles = new Map<string, Record<string, Record<string, string | ((...a: any[]) => string)>>>()
export const __mockLocale = nanoAtom<string>('en')

export function registerMockPluginI18n(
  pluginId: string,
  bundles: Record<string, Record<string, string | ((...a: any[]) => string)> | undefined>
): () => void {
  const clean: Record<string, Record<string, string | ((...a: any[]) => string)>> = {}
  for (const [loc, msgs] of Object.entries(bundles)) {
    if (msgs) clean[loc] = msgs
  }
  mockLocaleBundles.set(pluginId, clean)
  return () => {
    mockLocaleBundles.delete(pluginId)
  }
}

export function translateMockPlugin(pluginId: string, key: string, ...args: unknown[]): string {
  const bundles = mockLocaleBundles.get(pluginId)
  const locale = __mockLocale.get()
  const entry = bundles?.[locale]?.[key] ?? bundles?.en?.[key]
  if (typeof entry === 'function') return entry(...args)
  return typeof entry === 'string' ? entry : key
}

export function usePluginI18n(pluginId: string) {
  useStore(__mockLocale)
  return (key: string, ...args: unknown[]) => translateMockPlugin(pluginId, key, ...args)
}

export const Button: React.FC<React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string }> = ({
  children,
  variant: _v,
  size: _s,
  ...props
}) => <button {...props}>{children}</button>

export const Kbd: React.FC<React.HTMLAttributes<HTMLElement> & { size?: string; variant?: string }> = ({
  children,
  size: _s,
  variant: _v,
  ...props
}) => <kbd {...props}>{children}</kbd>

export const KbdGroup: React.FC<
  Omit<React.HTMLAttributes<HTMLSpanElement>, 'children'> & { keys: string[]; size?: string; variant?: string }
> = ({ keys, size: _s, variant: _v, ...props }) => (
  <span aria-label={keys.join(' ')} data-mock-kbd-group="" {...props}>
    {keys.map((key, index) => (
      <kbd key={`${key}-${index}`}>{key}</kbd>
    ))}
  </span>
)

export const Tip: React.FC<{ label?: React.ReactNode; side?: string; children: React.ReactNode }> = ({
  label,
  children
}) =>
  label ? (
    <span data-mock-tip={typeof label === 'string' ? label : ''} style={{ display: 'contents' }}>
      {children}
    </span>
  ) : (
    <>{children}</>
  )

export const Codicon: React.FC<React.HTMLAttributes<HTMLSpanElement> & { name: string }> = ({ name, ...props }) => (
  <span data-codicon={name} {...props} />
)

export const ListRow: React.FC<{
  title: React.ReactNode
  description?: React.ReactNode
  action?: React.ReactNode
  below?: React.ReactNode
  wide?: boolean
}> = ({ title, description, action, below }) => (
  <div data-mock-list-row="">
    <div>{title}</div>
    {description ? <div>{description}</div> : null}
    {action ? <div>{action}</div> : null}
    {below ? <div>{below}</div> : null}
  </div>
)

export const ToggleRow: React.FC<{
  label: string
  description?: React.ReactNode
  checked: boolean
  onChange: (on: boolean) => void
}> = ({ label, description, checked, onChange }) => (
  <label data-mock-toggle-row="">
    <span>{label}</span>
    {description ? <span>{description}</span> : null}
    <input
      aria-label={label}
      checked={checked}
      onChange={(e) => onChange(e.target.checked)}
      type="checkbox"
    />
  </label>
)

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange
}: {
  options: readonly { id: T; label: string }[]
  value: T
  onChange: (id: T) => void
}) {
  return (
    <div data-mock-segmented="">
      {options.map((opt) => (
        <button
          aria-pressed={value === opt.id}
          key={opt.id}
          onClick={() => onChange(opt.id)}
          type="button"
        >
          {opt.label}
        </button>
      ))}
    </div>
  )
}

const PopoverOpenContext = createContext<boolean>(false)

export const Popover: React.FC<{ open?: boolean; children?: React.ReactNode }> = ({
  open = false,
  children
}) => <PopoverOpenContext.Provider value={open}>{children}</PopoverOpenContext.Provider>

export const PopoverTrigger: React.FC<{ asChild?: boolean; children?: React.ReactNode }> = ({ children }) => (
  <>{children}</>
)

export const PopoverContent: React.FC<
  React.HTMLAttributes<HTMLDivElement> & {
    side?: string
    align?: string
    variant?: string
    sideOffset?: number
    collisionPadding?: number
    arrowPadding?: number
    onOpenAutoFocus?: (e: Event) => void
    onCloseAutoFocus?: (e: Event) => void
    onEscapeKeyDown?: (e: KeyboardEvent) => void
    updatePositionStrategy?: string
  }
> = ({
  children,
  side,
  align: _a,
  variant: _v,
  sideOffset: _so,
  collisionPadding: _cp,
  arrowPadding: _ap,
  onOpenAutoFocus: _oaf,
  onCloseAutoFocus: _caf,
  onEscapeKeyDown: _ekd,
  updatePositionStrategy,
  ...props
}) => {
  const open = useContext(PopoverOpenContext)
  if (!open) return null
  return (
    <div data-mock-popover-side={side} data-mock-position-strategy={updatePositionStrategy} {...props}>
      {children}
    </div>
  )
}

const makeIcon = (name: string) =>
  function MockIcon(props: React.SVGProps<SVGSVGElement>) {
    return <svg data-icon={name} {...props} />
  }

export const icons = {
  Check: makeIcon('Check'),
  Copy: makeIcon('Copy'),
  CornerDownLeft: makeIcon('CornerDownLeft'),
  MessageCode: makeIcon('MessageCode'),
  MessageSquareText: makeIcon('MessageSquareText'),
  Settings2: makeIcon('Settings2'),
  Trash2: makeIcon('Trash2'),
  X: makeIcon('X')
}
