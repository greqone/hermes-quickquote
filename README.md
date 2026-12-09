# Quick Quote for Hermes Desktop

![Quick Quote: select part of a reply, quote it into your next message](docs/images/banner.png)

Select any part of a model's reply, press **Quote** (or `Alt+Q`) and the passage lands in that chat's composer as a Markdown quote, with the caret on a fresh line below it, ready for your question. Collect several quotes before you send. A small strip above the input lists them, and you can remove any one of them without touching the rest of your draft.

Desktop-only plugin (`desktop/plugin.js`). It adds no agent tools, hooks, middleware or environment variables, makes no network calls and has no telemetry.

| | |
| --- | --- |
| ![Selecting text in a reply shows a floating Quote button](docs/images/popover.png) | ![Two quotes tracked above the composer, followed by a question](docs/images/composer.png) |
| **Select.** A small Quote / Copy toolbar appears above the selection once you release the mouse. | **Ask.** Each quote goes into the draft as a Markdown block. The strip above the input tracks them. |

## Features

- **Quote from the selection.** The toolbar appears after you release the mouse, never mid-drag, and follows the text while the thread scrolls. Keyboard selections (Shift+arrows) work too. `Escape` dismisses it.
- **One shortcut.** `Alt+Q` (`⌥Q` on macOS) quotes the current selection. Rebind it under *Settings → Keyboard Shortcuts*. The command palette (`⌘K` / `Ctrl+K`) has *Quote selected text*, *Copy selected text as quote* and *Clear quoted excerpts in composer*.
- **Code-aware.** Inside a code block, the excerpt keeps its indentation and is wrapped in a fenced block with its language (` ```ts `). The fence widens when the excerpt itself contains backticks.
- **Quote strip.** Above each composer there is a compact list of the quotes in that draft, each with **×** to remove it, plus **Clear all**. Removal deletes only the text the plugin inserted. Your own words, including an identical sentence elsewhere in the draft, stay put.
- **Right chat, every time.** A quote goes only into the composer of the chat you selected it in. This holds in split tiles and in the popped-out composer. If that composer has switched to another chat in the meantime, the quote is dropped rather than written somewhere else.
- **Copy as quote.** The copy icon puts the same formatted block on the clipboard instead.
- **English and Polish.** The UI follows the app language.

## Settings

*Settings → Plugins → Quick Quote*, with a live preview of exactly what will be inserted:

![Quick Quote settings page](docs/images/settings.png)

| Setting | Options | Default |
| --- | --- | --- |
| Quote format | Markdown (`> …`), Labeled (`> Quote:`), Tagged (`<quote>…</quote>`) | Markdown |
| Selectable messages | Assistant only, All messages | Assistant only |
| Show quote strip above composer | on / off | on |
| Preserve code block fences | on / off | on |

Long selections are cut at 4,000 characters, ending with `…`.

## Install

Requires Hermes **0.23.6** or newer.

```bash
hermes plugins install hermes-quickquote
hermes plugins enable hermes-quickquote
```

Or from source:

```bash
hermes plugins install https://github.com/greqone/hermes-quickquote
```

Then toggle it on under *Capabilities → Plugins* in Hermes Desktop if it is not already enabled.

## What it touches

Everything a reviewer would want to know before installing:

- **Reads** the current text selection (`window.getSelection()` and its on-screen rectangle) and the transcript's markup around it. That is the message role, the documented `data-chat-surface` / `data-composer-target` attributes and Desktop's chat-surface identity (`data-composer-surface-id` ↔ `data-composer-owner`), used to work out which chat a selection belongs to. It also reads the `language-*` class of a code block.
- **Writes** your draft only through the SDK composer API (`host.composer.getDraft`, `setDraft`, `focus`), addressed by session id, and only when you press Quote, `Alt+Q`, a palette entry, **×** or **Clear all**. It never sends a message. A pass-through composer middleware re-reads the strip after you send, and it returns your message unchanged.
- **Listens** on the document for selection, pointer and keyboard events, and for `beforeinput`, `paste`, `cut`, `drop`, `compositionstart` and `input` on composer editors, in the capture phase. These listeners only observe, so the strip can tell your edits from its own quotes. They never cancel or change an event. After a quote is inserted it clears the page selection.
- **Stores** its four settings in plugin storage (`ctx.storage`, key `settings.v1`). The quotes themselves are kept in memory only.
- **Clipboard** only when you click Copy or run the copy palette entry, through the SDK's `writeClipboardText`.
- **No** network calls, credentials, files, shell commands, background processes or telemetry.

## Limits

- **Same chat open twice** (the main pane and a tile on the same session): Desktop cannot tell the two drafts apart by session id. Quoting and the strip's remove buttons are disabled there, with a note, until one of them closes.
- **Desktop repaints the draft by itself**, for example when you cancel editing a queued message or insert a voice transcript. The quoted text stays in your draft, but the strip drops its **×** for those quotes rather than guess which text is whose.
- A quote is refused, not inserted, when the selection contains a literal `@terminal:` reference, or when the selection or your draft holds an `@`-reference that Desktop would rewrite on the way back in. Inserting it would change what Desktop sends.

## Development

```bash
npm install
npm run check      # tsc --noEmit, esbuild -> desktop/plugin.js, vitest (113 tests)
npm run visual     # headless Chromium: the shipped bundle in real Desktop components, dark + light
npm run gallery    # regenerates docs/images/* from the shipped bundle
hermes plugins validate . --json
```

`visual` and `gallery` mount the shipped `desktop/plugin.js` inside real Hermes Desktop components and compiled CSS in their own headless Chromium. They need a Hermes Desktop checkout or install, found at `HERMES_DESKTOP_DIR` or the default install path. Output goes outside the plugin tree except for `gallery`, which writes `docs/images/`. The conversation in the screenshots is a fixture. The plugin UI in them is the real render.

## License

MIT
