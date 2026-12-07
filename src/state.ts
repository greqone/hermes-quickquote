import { atom, host, type PluginStorage } from '@hermes/plugin-sdk'

import { createQuotePreview, DEFAULT_MAX_QUOTE_CHARS, findExactBlockOccurrences, type QuoteStyle } from './format'
import type { CapturedSelection, QuoteSourceScope } from './selection'

export interface QuickQuoteSettings {
  readonly style: QuoteStyle
  readonly sources: QuoteSourceScope
  readonly showComposerStrip: boolean
  readonly wrapCodeBlocks: boolean
  readonly maxChars: number
}

export interface QuotedEntry {
  readonly id: string
  readonly rawText: string
  readonly formattedBlock: string
  readonly preview: string
  readonly lineCount: number
  readonly isCode: boolean
  readonly codeLanguage: string | null
  readonly createdAt: number
}

export interface RegisteredComposerSurface {
  readonly token: string
  /** Live `data-composer-target` of the chat surface this composer sits in (re-read: pop-out moves it). */
  readonly getComposerTarget: () => string | null
  readonly sessionId: string | null
  readonly storedSessionId: string | null
  /** Live visibility probe (keep-alive panes hide without unmounting). */
  readonly isVisible: () => boolean
}

function surfaceVisible(surface: RegisteredComposerSurface): boolean {
  try {
    return surface.isVisible()
  } catch {
    return false
  }
}

export interface ResolvedQuoteDestination {
  /** Key in `$quotesBySession` (matches `sessionKeyForComposer`). */
  readonly stripKey: string
  /** Address passed to `host.composer.*`: stored/runtime id, or `'new'` for the fresh draft. */
  readonly composerAddress: string
  /** True when two mounted surfaces share the same session id, making host bus routing ambiguous. */
  readonly ambiguous: boolean
}

export const DEFAULT_SETTINGS: QuickQuoteSettings = {
  style: 'markdown',
  sources: 'assistant',
  showComposerStrip: true,
  wrapCodeBlocks: true,
  maxChars: DEFAULT_MAX_QUOTE_CHARS
}

const STORAGE_KEY = 'settings.v1'
const MAX_QUOTES_PER_SESSION = 32
const MAX_TRACKED_SESSIONS = 24
const LAST_SELECTION_TTL_MS = 15_000
export const FRESH_SESSION_KEY = '__new__'

let boundStorage: PluginStorage | null = null
let entryCounter = 0
let pluginGeneration = 0
let lastCapturedSnapshot: { selection: CapturedSelection; capturedAt: number } | null = null
const mountedSurfaces = new Map<string, RegisteredComposerSurface>()

function surfaceTarget(surface: RegisteredComposerSurface): string | null {
  try {
    return surface.getComposerTarget()
  } catch {
    return null
  }
}

export const $settings = atom<QuickQuoteSettings>({ ...DEFAULT_SETTINGS })
export const $activeSelection = atom<CapturedSelection | null>(null)
export const $quotesBySession = atom<Record<string, readonly QuotedEntry[]>>({})
/**
 * Single-portal ownership token: ensures that even when multiple chat tiles
 * or keep-alive tabs mount `COMPOSER_AREAS.top` simultaneously, only one
 * visible floating popover renders.
 */
export const $popoverHostToken = atom<string | null>(null)
/** Bumped whenever the set of mounted composer surfaces changes (drives duplicate-owner UI guards). */
export const $surfaceRevision = atom(0)

export function getPluginGeneration(): number {
  return pluginGeneration
}

export function bumpPluginGeneration(): number {
  pluginGeneration += 1
  return pluginGeneration
}

export function rememberCapturedSelection(selection: CapturedSelection | null): void {
  if (selection) {
    lastCapturedSnapshot = { selection, capturedAt: Date.now() }
  }
}

export function clearRememberedSelection(): void {
  lastCapturedSnapshot = null
}

/**
 * Return the most recent valid selection if still within the short command-palette
 * grace window (opening `⌘K` focuses the palette input and collapses DOM selection).
 */
export function getRecentCapturedSelection(now = Date.now()): CapturedSelection | null {
  if (!lastCapturedSnapshot) return null
  if (now - lastCapturedSnapshot.capturedAt > LAST_SELECTION_TTL_MS) {
    lastCapturedSnapshot = null
    return null
  }
  return lastCapturedSnapshot.selection
}

function reelectPopoverHost(): void {
  const activeSel = $activeSelection.get()
  const surfaces = Array.from(mountedSurfaces.values())
  if (surfaces.length === 0) {
    if ($popoverHostToken.get() !== null) {
      $popoverHostToken.set(null)
    }
    return
  }

  // Prefer the visible surface matching the active selection's composer target,
  // then any visible surface, then any mounted surface as fallback.
  const matchingVisible = activeSel?.composerTarget
    ? surfaces.find((s) => surfaceTarget(s) === activeSel.composerTarget && surfaceVisible(s))
    : undefined
  const current = $popoverHostToken.get()
  const currentSurface = current ? mountedSurfaces.get(current) : undefined

  if (matchingVisible) {
    if (current !== matchingVisible.token) {
      $popoverHostToken.set(matchingVisible.token)
    }
    return
  }

  if (currentSurface && surfaceVisible(currentSurface)) {
    return
  }

  const anyVisible = surfaces.find(surfaceVisible)
  const chosen = anyVisible ?? surfaces[0]
  if (chosen && chosen.token !== current) {
    $popoverHostToken.set(chosen.token)
  }
}

export function registerComposerSurface(surface: RegisteredComposerSurface): void {
  const previous = mountedSurfaces.get(surface.token)
  // A composer now showing a different session: a remembered palette snapshot
  // may belong to the session that just left, so it is no longer quotable.
  if (previous && surfaceSessionId(previous) !== surfaceSessionId(surface)) {
    clearRememberedSelection()
  }
  mountedSurfaces.set(surface.token, surface)
  $surfaceRevision.set($surfaceRevision.get() + 1)
  reelectPopoverHost()
}

export function unregisterComposerSurface(token: string): void {
  mountedSurfaces.delete(token)
  $surfaceRevision.set($surfaceRevision.get() + 1)
  reelectPopoverHost()
}

function surfaceSessionId(surface: RegisteredComposerSurface): string | null {
  return surface.storedSessionId ?? surface.sessionId
}

export function ensurePopoverHostForSelection(): void {
  reelectPopoverHost()
}

export function hasAnyTrackedQuotes(): boolean {
  const map = $quotesBySession.get()
  for (const key in map) {
    if ((map[key]?.length ?? 0) > 0) return true
  }
  return false
}

function sanitizeSettings(raw: unknown): QuickQuoteSettings {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_SETTINGS }
  }
  const obj = raw as Record<string, unknown>
  const style: QuoteStyle =
    obj.style === 'markdown' || obj.style === 'labeled' || obj.style === 'xml'
      ? obj.style
      : DEFAULT_SETTINGS.style
  const sources: QuoteSourceScope =
    obj.sources === 'assistant' || obj.sources === 'all'
      ? obj.sources
      : DEFAULT_SETTINGS.sources
  const showComposerStrip =
    typeof obj.showComposerStrip === 'boolean'
      ? obj.showComposerStrip
      : DEFAULT_SETTINGS.showComposerStrip
  const wrapCodeBlocks =
    typeof obj.wrapCodeBlocks === 'boolean'
      ? obj.wrapCodeBlocks
      : DEFAULT_SETTINGS.wrapCodeBlocks
  const maxChars =
    typeof obj.maxChars === 'number' && Number.isFinite(obj.maxChars) && obj.maxChars >= 200 && obj.maxChars <= 20000
      ? Math.round(obj.maxChars)
      : DEFAULT_SETTINGS.maxChars

  return { style, sources, showComposerStrip, wrapCodeBlocks, maxChars }
}

export function initStorage(storage: PluginStorage): void {
  boundStorage = storage
  try {
    const saved = storage.get<unknown>(STORAGE_KEY, null)
    $settings.set(sanitizeSettings(saved))
  } catch {
    $settings.set({ ...DEFAULT_SETTINGS })
  }
}

export function updateSettings(patch: Partial<QuickQuoteSettings>): QuickQuoteSettings {
  const next = sanitizeSettings({ ...$settings.get(), ...patch })
  $settings.set(next)
  try {
    boundStorage?.set(STORAGE_KEY, next)
  } catch {
    // Storage failures never break the UI.
  }
  return next
}

/**
 * Canonical key for indexing quotes by composer session.
 */
export function normalizeSessionKey(sessionId: string | null | undefined): string {
  const trimmed = typeof sessionId === 'string' ? sessionId.trim() : ''
  return trimmed.length > 0 && trimmed !== 'new' ? trimmed : FRESH_SESSION_KEY
}

/**
 * Convert a canonical strip key back into the SDK `host.composer` address.
 */
export function composerAddressFromStripKey(stripKey: string): string {
  return stripKey === FRESH_SESSION_KEY ? 'new' : stripKey
}

/**
 * Resolve the session key used for `ComposerQuoteStrip` storage lookup.
 */
export function sessionKeyForComposer(info: {
  sessionId: string | null
  storedSessionId: string | null
}): string {
  return normalizeSessionKey(info.storedSessionId ?? info.sessionId)
}

/**
 * Resolve the composer address (`host.composer.*`) for a `ComposerQuoteStrip` instance.
 */
export function composerAddressForComposer(info: {
  sessionId: string | null
  storedSessionId: string | null
}): string {
  const id = info.storedSessionId ?? info.sessionId
  return id && id.trim().length > 0 ? id : 'new'
}

/**
 * Check whether two distinct mounted composer surfaces currently hold the same
 * durable/runtime session id (e.g. same conversation open in both `main` and a
 * split tile), where the host draft bus cannot disambiguate between them.
 */
function hasDuplicateMountedSession(id: string): boolean {
  let count = 0
  for (const surface of mountedSurfaces.values()) {
    const surfaceId = surface.storedSessionId ?? surface.sessionId
    if (surfaceId === id) {
      count += 1
      if (count > 1) return true
    }
  }
  return false
}

/**
 * True when more than one mounted composer answers for the session behind
 * `stripKey`. Desktop lets the first matching subscriber claim id-addressed
 * draft requests, so reads/writes could land in the composer the user did not
 * act on — every destructive or reconciling operation fails closed instead.
 */
export function isStripKeyAmbiguous(stripKey: string): boolean {
  return stripKey !== FRESH_SESSION_KEY && hasDuplicateMountedSession(stripKey)
}

/**
 * Resolve the strip key and `host.composer` address for a captured selection
 * from the exact mounted chat surface the text was selected in. Returns null
 * when no mounted composer owns that surface — a selection is never routed by
 * global focus/active-session state.
 */
export function resolveDestinationForSelection(selection: CapturedSelection): ResolvedQuoteDestination | null {
  // 1. Split tile (`tile:<storedSessionId>`): explicit session identity.
  if (selection.sessionTarget) {
    const id = selection.sessionTarget
    return {
      stripKey: normalizeSessionKey(id),
      composerAddress: id,
      ambiguous: hasDuplicateMountedSession(id)
    }
  }

  // 2. The mounted composer whose chat surface holds the selection (e.g. 'main').
  const target = selection.composerTarget
  if (!target) return null

  const candidates = Array.from(mountedSurfaces.values()).filter((s) => surfaceTarget(s) === target)
  const visible = candidates.filter(surfaceVisible)
  // Keep-alive tabs can mount several hidden primary composers; only a single
  // visible owner is unambiguous.
  const surface = visible.length === 1 ? visible[0] : candidates.length === 1 ? candidates[0] : undefined
  if (!surface) return null

  const id = surfaceSessionId(surface)
  if (!id) {
    return { stripKey: FRESH_SESSION_KEY, composerAddress: 'new', ambiguous: false }
  }
  return {
    stripKey: normalizeSessionKey(id),
    composerAddress: id,
    ambiguous: hasDuplicateMountedSession(id)
  }
}

/**
 * Stamp a fresh capture with the session that owns its thread right now, or
 * drop it (null) when no composer owns it. Quoting later re-resolves and
 * refuses when the owner changed in between.
 */
export function bindSelectionOwner(selection: CapturedSelection | null): CapturedSelection | null {
  if (!selection) return null
  const dest = resolveDestinationForSelection(selection)
  if (!dest) return null
  return { ...selection, ownerKey: dest.stripKey, selectionKey: `${selection.selectionKey}|${dest.stripKey}` }
}

/**
 * Resolve the currently focused session for focus-following palette commands
 * (e.g. "Clear quoted excerpts in composer").
 */
export function resolveFocusedDestination(): ResolvedQuoteDestination {
  const focusedStored = host.state?.focusedStoredSessionId?.get?.() ?? null
  if (focusedStored) {
    return {
      stripKey: normalizeSessionKey(focusedStored),
      composerAddress: focusedStored,
      ambiguous: hasDuplicateMountedSession(focusedStored)
    }
  }

  const focusedRuntime = host.state?.focusedSessionId?.get?.() ?? null
  if (focusedRuntime) {
    return {
      stripKey: normalizeSessionKey(focusedRuntime),
      composerAddress: focusedRuntime,
      ambiguous: hasDuplicateMountedSession(focusedRuntime)
    }
  }

  const activeRuntime = host.state?.activeSessionId?.get?.() ?? null
  if (activeRuntime) {
    return {
      stripKey: normalizeSessionKey(activeRuntime),
      composerAddress: activeRuntime,
      ambiguous: hasDuplicateMountedSession(activeRuntime)
    }
  }

  return {
    stripKey: FRESH_SESSION_KEY,
    composerAddress: 'new',
    ambiguous: false
  }
}

export function recordQuoteForSession(
  stripKeyOrSessionId: string | null,
  payload: {
    rawText: string
    formattedBlock: string
    isCode: boolean
    codeLanguage: string | null
  }
): QuotedEntry {
  const key = stripKeyOrSessionId === FRESH_SESSION_KEY ? FRESH_SESSION_KEY : normalizeSessionKey(stripKeyOrSessionId)
  const preview = createQuotePreview(payload.rawText)
  entryCounter += 1

  const entry: QuotedEntry = {
    id: `qq-${Date.now()}-${entryCounter}`,
    rawText: payload.rawText,
    formattedBlock: payload.formattedBlock,
    preview: preview.singleLine,
    lineCount: preview.lineCount,
    isCode: payload.isCode,
    codeLanguage: payload.codeLanguage,
    createdAt: Date.now()
  }

  const currentMap = $quotesBySession.get()
  const existing = currentMap[key] ?? []
  const nextList = [...existing, entry].slice(-MAX_QUOTES_PER_SESSION)

  const nextMap: Record<string, readonly QuotedEntry[]> = { ...currentMap, [key]: nextList }

  // Bound total tracked sessions to prevent unbounded growth in long-lived windows.
  const keys = Object.keys(nextMap)
  if (keys.length > MAX_TRACKED_SESSIONS) {
    const oldestKey = keys.find((k) => k !== key)
    if (oldestKey) {
      delete nextMap[oldestKey]
    }
  }

  $quotesBySession.set(nextMap)
  return entry
}

export function dropQuoteEntry(stripKeyOrSessionId: string | null, entryId: string): void {
  const key = stripKeyOrSessionId === FRESH_SESSION_KEY ? FRESH_SESSION_KEY : normalizeSessionKey(stripKeyOrSessionId)
  const currentMap = $quotesBySession.get()
  const list = currentMap[key]
  if (!list || list.length === 0) return

  const filtered = list.filter((item) => item.id !== entryId)
  const nextMap = { ...currentMap }
  if (filtered.length === 0) {
    delete nextMap[key]
  } else {
    nextMap[key] = filtered
  }
  $quotesBySession.set(nextMap)
}

export function clearSessionQuotes(stripKeyOrSessionId: string | null): void {
  const key = stripKeyOrSessionId === FRESH_SESSION_KEY ? FRESH_SESSION_KEY : normalizeSessionKey(stripKeyOrSessionId)
  const currentMap = $quotesBySession.get()
  if (!(key in currentMap)) return
  const nextMap = { ...currentMap }
  delete nextMap[key]
  $quotesBySession.set(nextMap)
}

/**
 * Reconcile tracked quote entries 1-to-1 against exact, line-bounded occurrences
 * in the live composer draft. Handles duplicate identical quotes accurately:
 * if 2 identical quotes were tracked and 1 remains in the draft, exactly 1 stays.
 */
export function pruneQuotesNotInDraft(stripKeyOrSessionId: string | null, liveDraft: string): void {
  const key = stripKeyOrSessionId === FRESH_SESSION_KEY ? FRESH_SESSION_KEY : normalizeSessionKey(stripKeyOrSessionId)
  const currentMap = $quotesBySession.get()
  const list = currentMap[key]
  if (!list || list.length === 0) return

  if (liveDraft.trim().length === 0) {
    clearSessionQuotes(key)
    return
  }

  const availableByBlock = new Map<string, number>()
  const remaining: QuotedEntry[] = []

  for (const item of list) {
    const block = item.formattedBlock.trim()
    let avail = availableByBlock.get(block)
    if (avail === undefined) {
      avail = findExactBlockOccurrences(liveDraft, block).length
    }
    if (avail > 0) {
      remaining.push(item)
      availableByBlock.set(block, avail - 1)
    }
  }

  if (remaining.length === list.length) return

  const nextMap = { ...currentMap }
  if (remaining.length === 0) {
    delete nextMap[key]
  } else {
    nextMap[key] = remaining
  }
  $quotesBySession.set(nextMap)
}

export function resetAllState(): void {
  bumpPluginGeneration()
  boundStorage = null
  lastCapturedSnapshot = null
  mountedSurfaces.clear()
  $activeSelection.set(null)
  $quotesBySession.set({})
  $popoverHostToken.set(null)
  $settings.set({ ...DEFAULT_SETTINGS })
}
