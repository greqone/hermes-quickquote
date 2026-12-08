import { atom, host, type PluginStorage } from '@hermes/plugin-sdk'

import {
  captureDomAnchor,
  type CharRange,
  type DomSpanAnchor,
  locateAnchorInSegments,
  resolveDomAnchor,
  walkEditorSegments
} from './editor-dom'
import {
  createQuotePreview,
  DEFAULT_MAX_QUOTE_CHARS,
  mapSpansThroughKnownRewrite,
  type QuoteStyle,
  reconcileSpans,
  type TrackedSpan
} from './format'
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
  /** Offset of `formattedBlock` in the session's last known draft (see `trackedDrafts`). */
  readonly start: number
}

export interface RegisteredComposerSurface {
  readonly token: string
  /**
   * Live identity of the chat surface this composer belongs to (Desktop's
   * per-ChatView `data-composer-owner` / `data-composer-surface-id`). Re-read on
   * every lookup: a popped-out composer is re-parented under `document.body`.
   */
  readonly getSurfaceId: () => string | null
  /** Live composer target (`main`, `tile:<id>`), docked or floating. */
  readonly getComposerTarget: () => string | null
  /** Live contentEditable belonging to this composer surface (null in DOM-less test harnesses). */
  readonly getEditor?: () => HTMLElement | null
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

function surfaceIdOf(surface: RegisteredComposerSurface): string | null {
  try {
    return surface.getSurfaceId()
  } catch {
    return null
  }
}

function surfaceEditorOf(surface: RegisteredComposerSurface): HTMLElement | null {
  try {
    return surface.getEditor?.() ?? null
  } catch {
    return null
  }
}

/** Unique live contentEditable answering for a strip key, or null if absent/ambiguous. */
function findComposerEditorForKey(key: string): HTMLElement | null {
  let found: RegisteredComposerSurface | null = null
  for (const surface of mountedSurfaces.values()) {
    if (sessionKeyForComposer(surface) !== key) continue
    if (found) return null
    found = surface
  }
  return found ? surfaceEditorOf(found) : null
}

/** Live DOM anchors keyed by `QuotedEntry.id` (side map so entries stay serializable). */
const trackedAnchors = new Map<string, DomSpanAnchor>()

function dropAnchors(entries: readonly QuotedEntry[] | undefined): void {
  if (!entries) return
  for (const entry of entries) {
    trackedAnchors.delete(entry.id)
  }
}

function captureAnchorsForKey(key: string, draft: string, entries: readonly QuotedEntry[]): void {
  const editor = findComposerEditorForKey(key)
  for (const entry of entries) {
    const anchor = captureDomAnchor(editor, draft, entry.start, entry.formattedBlock)
    if (anchor) trackedAnchors.set(entry.id, anchor)
    else trackedAnchors.delete(entry.id)
  }
}

/**
 * Invalidate DOM anchors on `editor` before an imminent edit mutates the DOM.
 * `'all'` covers opaque operations (undo/redo/drop/unmappable selections);
 * explicit character ranges invalidate only spans they overlap (even when the
 * replacement text turns out byte-identical).
 */
export function invalidateEditorAnchors(editor: HTMLElement, ranges: readonly CharRange[] | 'all'): void {
  let hasOnEditor = false
  for (const anchor of trackedAnchors.values()) {
    if (anchor.editor === editor && !anchor.invalidated) {
      hasOnEditor = true
      break
    }
  }
  if (!hasOnEditor) return

  if (ranges === 'all') {
    for (const anchor of trackedAnchors.values()) {
      if (anchor.editor === editor) anchor.invalidated = true
    }
    return
  }

  if (ranges.length === 0) return
  const segments = walkEditorSegments(editor)
  for (const anchor of trackedAnchors.values()) {
    if (anchor.editor !== editor || anchor.invalidated) continue
    const span = locateAnchorInSegments(anchor, segments)
    if (!span || ranges.some((r) => r.start < span.end && span.start < r.end)) {
      anchor.invalidated = true
    }
  }
}

/**
 * Edit provenance. A snapshot diff cannot tell a quote from identical text
 * pasted over it, so composer edits are recorded (from keydown / beforeinput /
 * paste / cut / drop, before the DOM changes) with a monotonic sequence
 * number, and every tracked draft remembers the sequence it was read at.
 */
interface EditHint {
  readonly seq: number
  /** Chat surface whose composer was edited (null = unknown → counts for every session). */
  readonly surfaceId: string | null
  /** Upper bound of the text the edit replaced (a selection typed / pasted over). */
  readonly length: number
  /** Extent unknown (undo / redo / drop / selection across chips). */
  readonly opaque: boolean
}

const MAX_EDIT_HINTS = 512

let editSeq = 0
let editHints: EditHint[] = []

/** Record a composer edit that is about to happen (see `EditHint`). */
export function noteComposerEdit(hint: { length?: number; opaque?: boolean; surfaceId?: string | null }): void {
  editSeq += 1
  editHints.push({
    seq: editSeq,
    surfaceId: hint.surfaceId ?? null,
    length: Math.max(0, hint.length ?? 0),
    opaque: hint.opaque === true
  })
  if (editHints.length > MAX_EDIT_HINTS) {
    // Losing the oldest hints must never make an edit look harmless: collapse them into one opaque marker.
    const dropped = editHints.splice(0, editHints.length - MAX_EDIT_HINTS + 1)
    editHints.unshift({ seq: dropped[dropped.length - 1]!.seq, surfaceId: null, length: 0, opaque: true })
  }
}

/** Surface ids of the mounted composers answering for a strip key. */
function surfaceIdsForKey(key: string): Set<string> {
  const ids = new Set<string>()
  for (const surface of mountedSurfaces.values()) {
    if (sessionKeyForComposer(surface) !== key) continue
    const id = surfaceIdOf(surface)
    if (id) ids.add(id)
  }
  return ids
}

/** Sequence of the latest recorded edit; capture it BEFORE reading a draft. */
export function currentEditSeq(): number {
  return editSeq
}

/**
 * What is known about the edits made in `key`'s composer after a draft read at
 * `sinceSeq` (only consulted when the draft actually changed):
 * - no recorded composer edit → the change came from somewhere unobserved
 *   (Desktop restoring / replacing the draft) → opaque;
 * - an opaque edit (undo / redo, drop, a selection across lines or chips) → opaque;
 * - otherwise the total replaced length (0 for typing at a collapsed caret).
 *   Every replaced (non-identical) selection touches a changed character, so
 *   it lies within the diff hull ± that total.
 */
function editsSince(
  key: string,
  sinceSeq: number
): { hasHints: boolean; hasOpaque: boolean; replacedLength: number } {
  // Only edits made in this session's composer can explain its draft change.
  const own = surfaceIdsForKey(key)
  const applicable = editHints.filter((h) => h.seq > sinceSeq && (h.surfaceId === null || own.has(h.surfaceId)))
  const hasOpaque = applicable.some((h) => h.opaque)
  return {
    hasHints: applicable.length > 0,
    hasOpaque,
    replacedLength: hasOpaque ? 0 : applicable.reduce((sum, h) => sum + h.length, 0)
  }
}

/** Forget hints no tracked draft can still need. */
function pruneEditHints(): void {
  if (trackedSeqs.size === 0) {
    editHints = []
    return
  }
  const oldest = Math.min(...trackedSeqs.values())
  editHints = editHints.filter((h) => h.seq > oldest)
}

/**
 * The draft each tracked session had when its quote positions were last
 * reconciled. Every later read is diffed against it, so a quote is followed by
 * position rather than re-found by text (identical text the user types is
 * never mistaken for it).
 */
const trackedDrafts = new Map<string, string>()
/** `currentEditSeq()` at the moment each tracked draft was read. */
const trackedSeqs = new Map<string, number>()

function setTrackedDraft(key: string, draft: string, seq: number): void {
  trackedDrafts.set(key, draft)
  trackedSeqs.set(key, seq)
}

function forgetTrackedDraft(key: string): void {
  trackedDrafts.delete(key)
  trackedSeqs.delete(key)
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

  // 2. The mounted composer of the exact chat surface holding the selection
  //    (by surface identity — survives composer pop-out), else by target.
  const target = selection.composerTarget
  if (!target) return null

  const all = Array.from(mountedSurfaces.values())
  const bySurface = selection.surfaceId ? all.filter((s) => surfaceIdOf(s) === selection.surfaceId) : []
  const candidates = bySurface.length > 0 ? bySurface : all.filter((s) => surfaceTarget(s) === target)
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

function keyOf(stripKeyOrSessionId: string | null): string {
  return stripKeyOrSessionId === FRESH_SESSION_KEY ? FRESH_SESSION_KEY : normalizeSessionKey(stripKeyOrSessionId)
}

function setSessionEntries(key: string, list: readonly QuotedEntry[]): void {
  const currentMap = $quotesBySession.get()
  const prevList = currentMap[key]
  if (prevList && prevList.length > 0) {
    const kept = new Set(list.map((e) => e.id))
    for (const entry of prevList) {
      if (!kept.has(entry.id)) trackedAnchors.delete(entry.id)
    }
  }
  const nextMap: Record<string, readonly QuotedEntry[]> = { ...currentMap }
  if (list.length === 0) {
    delete nextMap[key]
    forgetTrackedDraft(key)
  } else {
    nextMap[key] = list
  }
  $quotesBySession.set(nextMap)
}

/**
 * Follow a session's tracked quotes from the last known draft to `draft`.
 * Quotes whose exact text can no longer be located are dropped (never guessed);
 * `claimed` spans are reserved for a quote being added. Returns the survivors.
 */
function followDraft(
  key: string,
  draft: string,
  seq: number,
  options: { claimed?: readonly TrackedSpan[]; knownEdit?: boolean } = {}
): readonly QuotedEntry[] {
  const { claimed = [], knownEdit = false } = options
  const list = $quotesBySession.get()[key] ?? []
  const prev = trackedDrafts.get(key)
  const prevSeq = trackedSeqs.get(key) ?? 0
  if (list.length === 0 || prev === undefined) {
    setTrackedDraft(key, draft, seq)
    return list
  }

  let starts: Array<number | null>
  if (knownEdit) {
    const spans = list.map((entry) => ({ start: entry.start, block: entry.formattedBlock }))
    const exact = mapSpansThroughKnownRewrite(prev, draft, spans, {
      claimed,
      prefixOnly: claimed.length > 0
    })
    starts = exact ?? reconcileSpans(prev, draft, spans, { claimed, knownEdit: true })
  } else {
    starts = new Array<number | null>(list.length).fill(null)
    const expectedEditor = findComposerEditorForKey(key)
    const unanchoredIndices: number[] = []

    list.forEach((entry, i) => {
      const anchor = trackedAnchors.get(entry.id)
      if (anchor) {
        starts[i] = resolveDomAnchor(anchor, draft, expectedEditor, entry.formattedBlock)
      } else {
        unanchoredIndices.push(i)
      }
    })

    if (unanchoredIndices.length > 0) {
      // Fallback when no live DOM editor was present at paint time: check edit
      // provenance even when `prev === draft` (byte-identical paste-over).
      const edits = editsSince(key, prevSeq)
      const opaque = edits.hasOpaque || (prev !== draft && !edits.hasHints)
      const fallbackStarts = reconcileSpans(
        prev,
        draft,
        unanchoredIndices.map((idx) => {
          const entry = list[idx]!
          return { start: entry.start, block: entry.formattedBlock }
        }),
        { replacedLength: edits.replacedLength, opaque }
      )
      unanchoredIndices.forEach((idx, j) => {
        starts[idx] = fallbackStarts[j] ?? null
      })
    }
  }

  const next: QuotedEntry[] = []
  list.forEach((entry, i) => {
    const start = starts[i]
    if (start === null || start === undefined) return
    next.push(start === entry.start ? entry : { ...entry, start })
  })

  setTrackedDraft(key, draft, seq)
  const changed = next.length !== list.length || next.some((entry, i) => entry !== list[i])
  if (changed) setSessionEntries(key, next)
  pruneEditHints()
  return next
}

/**
 * Track a quote that was just appended: `before` is the draft it was appended
 * to, `after` the draft the host painted, `span` where the quote sits in it.
 */
export function recordQuoteForSession(
  stripKeyOrSessionId: string | null,
  payload: {
    rawText: string
    isCode: boolean
    codeLanguage: string | null
    before: string
    after: string
    span: TrackedSpan
    /** `currentEditSeq()` captured before `before` was read. */
    seq: number
    /** True when the caller already synced `before` prior to repainting the editor. */
    beforeSynced?: boolean
  }
): QuotedEntry {
  const key = keyOf(stripKeyOrSessionId)
  // Edits made since the last sync, then the append itself — a known edit at
  // the end (plus any chip hydration), whose new span is reserved so no older
  // entry can be re-anchored onto it.
  if (!payload.beforeSynced) {
    followDraft(key, payload.before, payload.seq)
  }
  const existing = followDraft(key, payload.after, payload.seq, { claimed: [payload.span], knownEdit: true })

  const preview = createQuotePreview(payload.rawText)
  entryCounter += 1
  const entry: QuotedEntry = {
    id: `qq-${Date.now()}-${entryCounter}`,
    rawText: payload.rawText,
    formattedBlock: payload.span.block,
    preview: preview.singleLine,
    lineCount: preview.lineCount,
    isCode: payload.isCode,
    codeLanguage: payload.codeLanguage,
    createdAt: Date.now(),
    start: payload.span.start
  }

  const combined = [...existing, entry]
  const evicted = combined.length > MAX_QUOTES_PER_SESSION ? combined.slice(0, combined.length - MAX_QUOTES_PER_SESSION) : []
  const finalList = combined.slice(-MAX_QUOTES_PER_SESSION)
  dropAnchors(evicted)

  const currentMap = $quotesBySession.get()
  const nextMap: Record<string, readonly QuotedEntry[]> = {
    ...currentMap,
    [key]: finalList
  }
  setTrackedDraft(key, payload.after, payload.seq)

  // Bound total tracked sessions to prevent unbounded growth in long-lived windows.
  const keys = Object.keys(nextMap)
  if (keys.length > MAX_TRACKED_SESSIONS) {
    const oldestKey = keys.find((k) => k !== key)
    if (oldestKey) {
      dropAnchors(nextMap[oldestKey])
      delete nextMap[oldestKey]
      forgetTrackedDraft(oldestKey)
    }
  }

  $quotesBySession.set(nextMap)
  captureAnchorsForKey(key, payload.after, finalList)
  return entry
}

export function dropQuoteEntry(stripKeyOrSessionId: string | null, entryId: string): void {
  const key = keyOf(stripKeyOrSessionId)
  const list = $quotesBySession.get()[key]
  if (!list || list.length === 0) return
  setSessionEntries(
    key,
    list.filter((item) => item.id !== entryId)
  )
}

export function clearSessionQuotes(stripKeyOrSessionId: string | null): void {
  const key = keyOf(stripKeyOrSessionId)
  forgetTrackedDraft(key)
  if (!(key in $quotesBySession.get())) return
  setSessionEntries(key, [])
}

/**
 * Reconcile a session's tracked quotes with its live draft (by position, see
 * `followDraft`) and return the survivors with their current offsets. `seq` is
 * `currentEditSeq()` captured BEFORE the draft was read.
 */
export function syncTrackedQuotes(
  stripKeyOrSessionId: string | null,
  liveDraft: string,
  seq: number
): readonly QuotedEntry[] {
  const key = keyOf(stripKeyOrSessionId)
  const list = $quotesBySession.get()[key]
  if (!list || list.length === 0) return []
  if (liveDraft.trim().length === 0) {
    clearSessionQuotes(key)
    return []
  }
  return followDraft(key, liveDraft, seq)
}

/**
 * Record a removal the plugin performed: `edited` is the draft it wrote,
 * `survivors` the remaining entries already shifted into it, `painted` the
 * host's readback (followed as a known edit, e.g. chip hydration).
 */
export function commitTrackedDraft(
  stripKeyOrSessionId: string | null,
  edited: string,
  survivors: readonly QuotedEntry[],
  painted: string,
  seq: number
): void {
  const key = keyOf(stripKeyOrSessionId)
  setSessionEntries(key, survivors)
  if (survivors.length === 0) return
  setTrackedDraft(key, edited, seq)
  const finalList = followDraft(key, painted, seq, { knownEdit: true })
  captureAnchorsForKey(key, painted, finalList)
}

export function resetAllState(): void {
  bumpPluginGeneration()
  boundStorage = null
  lastCapturedSnapshot = null
  mountedSurfaces.clear()
  trackedAnchors.clear()
  trackedDrafts.clear()
  trackedSeqs.clear()
  editHints = []
  editSeq = 0
  $activeSelection.set(null)
  $quotesBySession.set({})
  $popoverHostToken.set(null)
  $settings.set({ ...DEFAULT_SETTINGS })
}
