declare module '@hermes/plugin-sdk' {
  import type * as React from 'react'
  import type { ReadableAtom, WritableAtom } from 'nanostores'

  export const COMPOSER_AREAS: {
    readonly top: 'composer.top'
    readonly bottom: 'composer.bottom'
    readonly underside: 'composer.underside'
    readonly leading: 'composer.leading'
    readonly actions: 'composer.actions'
    readonly middleware: 'composer.middleware'
    readonly attachments: 'composer.attachments'
    readonly microActions: 'composer.microActions'
    readonly atCompletions: 'composer.atCompletions'
    readonly modelPill: 'composer.modelPill'
    readonly contextMenu: 'composer.contextMenu'
  }

  export const KEYBINDS_AREA: 'keybinds'
  export const PALETTE_AREA: 'palette'
  export const STATUSBAR_AREAS: {
    readonly left: 'statusBar.left'
    readonly right: 'statusBar.right'
  }

  export interface ComposerSessionInfo {
    readonly sessionId: string | null
    readonly storedSessionId: string | null
  }

  export function useComposerSession(): ComposerSessionInfo

  export type ComposerInsertMode = 'block' | 'inline' | 'prefix'

  export interface ComposerDraft {
    text: string
    attachments?: unknown[]
  }

  export interface ComposerMiddleware {
    handler: (draft: ComposerDraft) => ComposerDraft | null | Promise<ComposerDraft | null>
  }

  export interface ComposerHost {
    getDraft: (sessionId?: string | null) => Promise<string | null>
    setDraft: (sessionId: string | null, text: string) => Promise<boolean>
    insertText: (
      sessionId: string | null,
      text: string,
      opts?: { mode?: ComposerInsertMode }
    ) => Promise<boolean>
    submit: (sessionId: string | null, text: string) => boolean
    focus: (sessionId?: string | null) => void
  }

  export interface HostState {
    readonly activeSessionId: ReadableAtom<string | null>
    readonly focusedSessionId: ReadableAtom<string | null>
    readonly focusedStoredSessionId: ReadableAtom<string | null>
    readonly busy?: ReadableAtom<boolean>
  }

  export interface Host {
    readonly composer?: ComposerHost
    readonly state: HostState
  }

  export const host: Host

  export interface PluginStorage {
    get: <T>(key: string, fallback: T) => T
    set: (key: string, value: unknown) => void
    remove?: (key: string) => void
  }

  export interface PluginSettingsPage {
    id: string
    title: string
    icon?: string
    order?: number
    render: () => React.ReactNode
  }

  export interface PluginContribution {
    id: string
    area: string
    order?: number
    render?: () => React.ReactNode
    data?: unknown
  }

  export type IconComponent = React.FC<React.SVGProps<SVGSVGElement> & { size?: number; strokeWidth?: number }>

  export interface PaletteContribution {
    id: string
    label: string
    action?: string
    icon?: IconComponent
    keywords?: string[]
    run: () => void
    detail?: () => string
    detailVariant?: 'muted' | 'state'
    keepOpen?: boolean
  }

  export interface KeybindContribution {
    id: string
    category?: 'composer' | 'profiles' | 'session' | 'navigation' | 'view'
    defaults?: readonly string[]
    label: string
    run: () => void
  }

  export type PluginMessageValue = string | ((...args: any[]) => string)
  export type PluginMessages = Record<string, PluginMessageValue>
  export type PluginLocaleBundles = Record<string, PluginMessages | undefined>
  export type PluginTranslate = (key: string, ...args: unknown[]) => string

  export interface PluginI18n {
    register: (bundles: PluginLocaleBundles) => () => void
    t: PluginTranslate
    onLocaleChange?: (listener: () => void) => () => void
  }

  export interface PluginContext {
    readonly source: string
    register: (c: PluginContribution) => () => void
    registerMany: (cs: PluginContribution[]) => () => void
    registerSettingsPage?: (page: PluginSettingsPage) => () => void
    onDispose: (fn: () => void) => void
    onEvent?: (type: string, listener: (event: { type?: string; [k: string]: unknown }) => void) => () => void
    setTimeout: (fn: () => void, ms: number) => () => void
    setInterval: (fn: () => void, ms: number) => () => void
    addEventListener: (
      target: EventTarget,
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: AddEventListenerOptions | boolean
    ) => () => void
    storage: PluginStorage
    i18n?: PluginI18n
  }

  export interface HermesPlugin {
    id: string
    name?: string
    description?: string
    defaultEnabled?: boolean
    capabilities?: readonly string[]
    register: (ctx: PluginContext) => void
  }

  export type HapticIntent =
    | 'cancel'
    | 'close'
    | 'crisp'
    | 'error'
    | 'open'
    | 'selection'
    | 'streamDone'
    | 'streamStart'
    | 'submit'
    | 'success'
    | 'tap'
    | 'warning'

  export function atom<T>(initial: T): WritableAtom<T>
  export function computed<T, S extends ReadableAtom<unknown>[]>(
    stores: S,
    cb: (...values: unknown[]) => T
  ): ReadableAtom<T>
  export function useValue<T>(store: ReadableAtom<T>): T
  export function cn(...inputs: Array<string | false | null | undefined>): string
  export function writeClipboardText(text: string): Promise<void>
  export function haptic(kind?: HapticIntent): void
  export const formatModifierToken: ((token: string) => string) | undefined
  export const usePluginI18n: ((pluginId: string) => PluginTranslate) | undefined

  export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
    variant?: 'default' | 'secondary' | 'ghost' | 'outline' | 'chip' | 'floating' | 'text' | 'textStrong' | 'destructive'
    size?: 'default' | 'xs' | 'sm' | 'lg' | 'inline' | 'micro' | 'icon' | 'icon-xs' | 'icon-compact' | 'icon-sm'
    asChild?: boolean
  }
  export const Button: React.FC<ButtonProps>

  export interface CodiconProps extends React.HTMLAttributes<HTMLSpanElement> {
    name: string
  }
  export const Codicon: React.FC<CodiconProps>

  export interface KbdProps extends React.HTMLAttributes<HTMLElement> {
    size?: 'sm' | 'md'
    variant?: 'default' | 'ghost' | 'capturing' | 'inverted'
  }
  export const Kbd: React.FC<KbdProps>

  export interface KbdGroupProps extends Omit<React.HTMLAttributes<HTMLSpanElement>, 'children'> {
    keys: string[]
    size?: 'sm' | 'md'
    variant?: 'default' | 'ghost' | 'capturing' | 'inverted'
  }
  export const KbdGroup: React.FC<KbdGroupProps>

  export interface ListRowProps {
    title: React.ReactNode
    description?: React.ReactNode
    hint?: React.ReactNode
    action?: React.ReactNode
    below?: React.ReactNode
    id?: string
    wide?: boolean
    className?: string
  }
  export const ListRow: React.FC<ListRowProps>

  export interface ToggleRowProps {
    checked: boolean
    below?: React.ReactNode
    description?: React.ReactNode
    disabled?: boolean
    hint?: React.ReactNode
    id?: string
    label: string
    onChange: (on: boolean) => void
    wide?: boolean
  }
  export const ToggleRow: React.FC<ToggleRowProps>

  export interface SegmentedControlOption<T extends string = string> {
    id: T
    label: string
    icon?: IconComponent
  }
  export interface SegmentedControlProps<T extends string = string> {
    options: readonly SegmentedControlOption<T>[]
    value: T
    onChange: (id: T) => void
    className?: string
    disabled?: boolean
    sizing?: 'equal' | 'content'
  }
  export function SegmentedControl<T extends string = string>(props: SegmentedControlProps<T>): React.ReactElement

  export interface PopoverProps {
    open?: boolean
    defaultOpen?: boolean
    onOpenChange?: (open: boolean) => void
    modal?: boolean
    children?: React.ReactNode
  }
  export const Popover: React.FC<PopoverProps>

  export interface PopoverTriggerProps extends React.HTMLAttributes<HTMLElement> {
    asChild?: boolean
    children?: React.ReactNode
  }
  export const PopoverTrigger: React.FC<PopoverTriggerProps>

  export interface PopoverContentProps extends React.HTMLAttributes<HTMLDivElement> {
    align?: 'start' | 'center' | 'end'
    side?: 'top' | 'right' | 'bottom' | 'left'
    sideOffset?: number
    alignOffset?: number
    collisionPadding?: number
    arrowPadding?: number
    variant?: 'default' | 'accent' | 'menu'
    onOpenAutoFocus?: (event: Event) => void
    onCloseAutoFocus?: (event: Event) => void
    onEscapeKeyDown?: (event: KeyboardEvent) => void
    onPointerDownOutside?: (event: Event) => void
    onInteractOutside?: (event: Event) => void
    /** Radix popper: `'always'` re-measures every frame (anchor follows scrolling text). */
    updatePositionStrategy?: 'optimized' | 'always'
    hideWhenDetached?: boolean
  }
  export const PopoverContent: React.FC<PopoverContentProps>

  export interface TipProps {
    /** Falsy = no tooltip; children render untouched. */
    label?: React.ReactNode
    side?: 'top' | 'right' | 'bottom' | 'left'
    align?: 'start' | 'center' | 'end'
    sideOffset?: number
    delayDuration?: number
    disabled?: boolean
    children: React.ReactNode
  }
  export const Tip: React.FC<TipProps>

  export const icons: {
    readonly Check: IconComponent
    readonly Copy: IconComponent
    readonly CornerDownLeft: IconComponent
    readonly MessageCode: IconComponent
    readonly MessageSquareText: IconComponent
    readonly Settings2: IconComponent
    readonly Trash2: IconComponent
    readonly X: IconComponent
    readonly [name: string]: IconComponent | undefined
  }
}
