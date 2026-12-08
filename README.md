# Quick Quote for Hermes Desktop

ChatGPT-style inline quoting for [Hermes Desktop](https://hermes-agent.nousresearch.com/docs). Select any passage in a model's reply to reveal a glass floating **Quote** popover and drop the formatted excerpt directly into that session's composer — complete with a compact per-session quote strip above the input.

## Features

- **Selection-anchored Quote popover** — Select text in any assistant reply (by mouse or keyboard) to reveal a theme-native floating **Quote** action right above the selection (automatically flipping below near the top edge and hiding while dragging so it never flickers).
- **Direct, transparent composer insertion** — Clicking **Quote** (or pressing `Alt+Q` / `⌥Q`) inserts the formatted excerpt straight into the active session's composer with a blank line beneath it and moves the caret there, ready for your follow-up. Works seamlessly with regular sends, queued messages, steering while busy, and split tiles.
- **Split-tile & multi-session isolation** — Quotes target the exact chat surface (`data-composer-target`) where you selected text, and the quote context strip in `COMPOSER_AREAS.top` reads `useComposerSession()` so tiles never leak into each other.
- **Per-session quote context strip** — Shows a compact, removable summary of every quoted excerpt currently in that composer's draft, with individual `×` removal and `Clear all` that sync straight back to the input.
- **Code-block aware** — Selecting inside a `<pre><code>` block preserves indentation and optionally wraps the excerpt in a fenced code block with its language (auto-widening backtick fences when the excerpt itself contains triple backticks).
- **Copy as quote** — One-click secondary icon copies the formatted quote through the SDK's `writeClipboardText` helper.
- **Configurable in Settings → Plugins → Quick Quote** — Choose quote format (`Markdown >`, `Labeled`, or `XML <quote>`), message scope (`Assistant only` or `All messages`), composer strip visibility, and code block fencing, with live EN/PL localization.

## Architecture & Hermes SDK Contracts

Built strictly inside the official Hermes Desktop Plugin SDK surface (`@hermes/plugin-sdk`, `react`, `react/jsx-runtime`) — zero Hermes core edits, zero forbidden DOM selectors, zero hardcoded colors, zero `hermes plugins validate` errors or warnings:

| Concern | Official Hermes SDK Seam |
| --- | --- |
| Per-session composer strip | `COMPOSER_AREAS.top` + `useComposerSession()` |
| Floating popover portal & theme | `Popover`, `PopoverTrigger`, `PopoverContent`, `Button`, `Kbd`, `icons` |
| Composer draft insertion / removal | `host.composer.getDraft` / `setDraft` / `focus` (session-id addressed; `insertText` is deliberately not used — see below) |
| Keyboard shortcut | `KEYBINDS_AREA` (`quickquote.quoteSelection`, default `Alt+Q`) |
| Command palette | `PALETTE_AREA` (`⌘K` entries linked to live keybind) |
| Settings page | `ctx.registerSettingsPage` (`ListRow`, `ToggleRow`, `SegmentedControl`) |
| Persistence & lifecycle | `ctx.storage`, `ctx.addEventListener`, `ctx.setTimeout`, `ctx.setInterval`, `ctx.onEvent`, `ctx.onDispose` |
| Clipboard & haptics | `writeClipboardText`, `haptic` |
| Localization | `ctx.i18n.register` + `usePluginI18n` (`en`, `pl`) |


### Routing & safety guarantees

- **A quote only lands in the chat it was selected from.** Each selection is bound to the composer that owns its thread at capture time; if that composer switches to another chat before the quote is written (palette open, queued operation), the quote is dropped rather than inserted elsewhere.
- **Session-id addressed writes.** Desktop's `insertText` resolves a session to a routing target synchronously but delivers one task later, so a primary composer that switched chats in between would claim it. `getDraft`/`setDraft` requests are claimed only by a surface that owns the session id at that instant.
- **Canonical tracking.** Desktop hydrates `@kind:value` and `/command` tokens while painting; the plugin re-reads the draft after writing and tracks the block exactly as the composer holds it.
- **Live DOM-node anchoring & non-destructive removal.** Each tracked quote is anchored directly to the live composer DOM nodes painted for it (plus capture-phase pre-edit invalidation for overlapping selections, opaque undo/paste/drop, and exact disjoint-edit offset mapping across reference hydration). Local edits outside the quote (typing, mouse-clicked `@file` completions, workspace file drops) preserve the quote's DOM nodes and keep it removable, while bare reference punctuation (`@file:report.md.`, `@folder:..`) is preserved explicitly across whole-draft writes. Any unobserved full-DOM host repaint (such as cancelling a queued-prompt edit or inserting a voice dictation transcript via `paintDraft`, which replace all editor child nodes without a plugin SDK notification) fails closed: your quoted text stays intact in the composer, and the strip drops its convenience `Remove` button rather than guessing ownership from text equality. Remove/Clear therefore delete only the span the plugin inserted; your own text, including an identical paragraph or a matching line inside another quote, is never touched.
- **Same chat open twice** (main pane + tile): Desktop cannot tell the two drafts apart by session id, so quoting and the strip's Remove/Clear controls are disabled (with an inline note explaining why) until one closes.
- **Popped-out composer:** selections are matched to their composer by Desktop's chat-surface identity (`data-composer-surface-id` ↔ `data-composer-owner`), so quoting keeps working when the composer floats above the window.

## Development

```bash
npm install
npm run typecheck
npm run build       # bundles src/plugin.tsx -> desktop/plugin.js
npm test            # unit, DOM selection, integration & admission tests
hermes plugins validate . --json
```

## License

MIT
